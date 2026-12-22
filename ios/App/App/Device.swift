import Capacitor
import EventKit
import UIKit
import UserNotifications

/// Things tasks can do on the iPhone or iPad itself, and extra time to finish work in the background.
@objc(Device)
class Device: CAPPlugin, CAPBridgedPlugin {
    let identifier = "Device"
    let jsName = "Device"
    let pluginMethods: [CAPPluginMethod] = ["work", "notify", "open", "addEvent", "addReminder"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let store = EKEventStore()
    private var wanted = false
    private var extra = UIBackgroundTaskIdentifier.invalid
    private var askedToNotify = false

    override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(away), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(back), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    /// iOS gives apps a short time to finish after they leave the screen. The page carries on when it returns.
    @objc private func away() {
        guard wanted, extra == .invalid else { return }
        extra = UIApplication.shared.beginBackgroundTask(withName: "Asaf is working") { [weak self] in
            self?.tell("Asaf is paused", "Open the app and it carries on.")
            self?.back()
        }
    }

    @objc private func back() {
        guard extra != .invalid else { return }
        UIApplication.shared.endBackgroundTask(extra)
        extra = .invalid
    }

    @objc func work(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            self.wanted = on
            if !on { self.back() }
            if on && !self.askedToNotify {
                self.askedToNotify = true
                UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
            }
            call.resolve()
        }
    }

    private func tell(_ title: String, _ text: String) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = text
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "asaf", content: c, trigger: nil))
    }

    @objc func notify(_ call: CAPPluginCall) {
        tell(call.getString("title") ?? "Asaf", call.getString("text") ?? "")
        call.resolve()
    }

    @objc func open(_ call: CAPPluginCall) {
        var text = call.getString("url") ?? ""
        if text.hasPrefix("geo:"), let q = text.components(separatedBy: "q=").last, text.contains("q=") { text = "maps://?q=\(q)" }
        guard let url = URL(string: text), ["http", "https", "mailto", "tel", "sms", "maps"].contains(url.scheme?.lowercased() ?? "") else {
            return call.reject("This kind of link cannot be opened.")
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url) { $0 ? call.resolve() : call.reject("No app on this device can open that.") }
        }
    }

    private func date(_ call: CAPPluginCall, _ key: String) -> Date? {
        call.getDouble(key).map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    @objc func addEvent(_ call: CAPPluginCall) {
        let save: (Bool, Error?) -> Void = { ok, _ in
            guard ok else { return call.reject("Asaf is not allowed to use the calendar. Turn it on in the Settings app, under Asaf.") }
            let e = EKEvent(eventStore: self.store)
            e.title = call.getString("title") ?? ""
            e.startDate = self.date(call, "start") ?? Date()
            e.endDate = self.date(call, "end") ?? e.startDate.addingTimeInterval(3600)
            e.isAllDay = call.getBool("allDay") ?? false
            e.location = call.getString("location")
            e.notes = call.getString("notes")
            e.calendar = self.store.defaultCalendarForNewEvents
            do {
                try self.store.save(e, span: .thisEvent)
                call.resolve(["saved": true])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
        if #available(iOS 17.0, *) { store.requestWriteOnlyAccessToEvents(completion: save) } else { store.requestAccess(to: .event, completion: save) }
    }

    @objc func addReminder(_ call: CAPPluginCall) {
        let save: (Bool, Error?) -> Void = { ok, _ in
            guard ok else { return call.reject("Asaf is not allowed to use Reminders. Turn it on in the Settings app, under Asaf.") }
            let r = EKReminder(eventStore: self.store)
            r.title = call.getString("title") ?? ""
            r.notes = call.getString("notes")
            r.calendar = self.store.defaultCalendarForNewReminders()
            if let due = self.date(call, "due") {
                r.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: due)
                r.addAlarm(EKAlarm(absoluteDate: due))
            }
            do {
                try self.store.save(r, commit: true)
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
        if #available(iOS 17.0, *) { store.requestFullAccessToReminders(completion: save) } else { store.requestAccess(to: .reminder, completion: save) }
    }
}
