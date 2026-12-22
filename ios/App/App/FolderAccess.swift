import Capacitor
import UIKit
import UniformTypeIdentifiers

class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(FolderAccess())
        bridge?.registerPluginInstance(Device())
    }
}

/// Reads and writes a folder the person picked in the Files app.
@objc(FolderAccess)
class FolderAccess: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    let identifier = "FolderAccess"
    let jsName = "FolderAccess"
    let pluginMethods: [CAPPluginMethod] = ["pick", "list", "stat", "read", "write", "mkdir", "remove"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private struct Problem: Error { let text: String }
    private let queue = DispatchQueue(label: "asaf.folders")
    private var open: [String: URL] = [:]
    private var waiting: CAPPluginCall?

    @objc func pick(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.waiting?.resolve([:])
            self.waiting = call
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
            picker.delegate = self
            self.bridge?.viewController?.present(picker, animated: true) {
                picker.presentationController?.delegate = self
            }
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = waiting else { return }
        waiting = nil
        guard let url = urls.first else { return call.resolve([:]) }
        let started = url.startAccessingSecurityScopedResource()
        defer { if started { url.stopAccessingSecurityScopedResource() } }
        do {
            let id = UUID().uuidString
            UserDefaults.standard.set(try url.bookmarkData(), forKey: "folder:\(id)")
            call.resolve(["id": id, "name": url.lastPathComponent])
        } catch {
            call.reject("This folder could not be opened. Choose another one.")
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { cancelled() }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { cancelled() }
    private func cancelled() {
        waiting?.resolve([:])
        waiting = nil
    }

    /// The folder itself. Access stays open while the app runs.
    private func root(_ id: String) throws -> URL {
        if let url = open[id] { return url }
        guard let data = UserDefaults.standard.data(forKey: "folder:\(id)") else { throw Problem(text: "Choose this folder again.") }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, bookmarkDataIsStale: &stale), url.startAccessingSecurityScopedResource() else {
            throw Problem(text: "Asaf can no longer open this folder. It may have been moved or deleted. Open it again.")
        }
        if stale, let fresh = try? url.bookmarkData() { UserDefaults.standard.set(fresh, forKey: "folder:\(id)") }
        open[id] = url
        return url
    }

    private func work(_ call: CAPPluginCall, _ run: @escaping (URL, String) throws -> [String: Any]) {
        queue.async {
            do {
                let path = call.getString("path") ?? ""
                let parts = path.split(separator: "/")
                if parts.contains("..") || parts.contains(".") { throw Problem(text: "Bad path.") }
                let base = try self.root(call.getString("id") ?? "")
                let url = parts.reduce(base) { $0.appendingPathComponent(String($1)) }
                // Links must not lead outside the folder.
                let real = base.resolvingSymlinksInPath().path
                let target = url.resolvingSymlinksInPath().path
                if target != real && !target.hasPrefix(real + "/") { throw Problem(text: "This path is a link that leaves the project folder.") }
                call.resolve(try run(url, path))
            } catch let p as Problem {
                call.reject(p.text)
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private static let keys: Set<URLResourceKey> = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
    private func describe(_ url: URL) -> [String: Any]? {
        var fresh = url
        fresh.removeAllCachedResourceValues()
        guard let v = try? fresh.resourceValues(forKeys: FolderAccess.keys) else { return nil }
        return ["dir": v.isDirectory ?? false, "size": v.fileSize ?? 0, "mtime": ((v.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000).rounded()]
    }

    @objc func list(_ call: CAPPluginCall) {
        work(call) { url, _ in
            let all = try FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: Array(FolderAccess.keys))
            return ["entries": all.compactMap { item -> [String: Any]? in
                guard var d = self.describe(item) else { return nil }
                d["name"] = item.lastPathComponent
                return d
            }]
        }
    }

    @objc func stat(_ call: CAPPluginCall) {
        work(call) { url, _ in
            guard FileManager.default.fileExists(atPath: url.path), let d = self.describe(url) else { return [:] }
            return ["stat": d]
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        work(call) { url, _ in ["data": try Data(contentsOf: url).base64EncodedString()] }
    }

    @objc func write(_ call: CAPPluginCall) {
        guard let data = Data(base64Encoded: call.getString("data") ?? "") else { return call.reject("Bad data.") }
        work(call) { url, _ in
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url)
            return [:]
        }
    }

    @objc func mkdir(_ call: CAPPluginCall) {
        work(call) { url, _ in
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return [:]
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        work(call) { url, path in
            if path.isEmpty { throw Problem(text: "The project folder itself cannot be deleted.") }
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
            return [:]
        }
    }
}
