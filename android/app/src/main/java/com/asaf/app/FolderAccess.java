package com.asaf.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Reads and writes a folder the person picked, through Android's own folder permission. */
@CapacitorPlugin(name = "FolderAccess")
public class FolderAccess extends Plugin {

    private static class Item {
        String docId;
        String name;
        boolean dir;
        long size;
        long mtime;
    }

    private interface Work {
        JSObject run(Uri tree, String path) throws Exception;
    }

    /** "tree|path" -> document id. Android has no lookup by path, so remember what listing found. */
    private final Map<String, String> known = new HashMap<>();

    @PluginMethod
    public void pick(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, i, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject());
            return;
        }
        Uri tree = data.getData();
        try {
            resolver().takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            JSObject out = new JSObject();
            out.put("id", Base64.encodeToString(tree.toString().getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING));
            out.put("name", nameOf(tree));
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Android did not allow Asaf to use this folder. Choose another one.");
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        work(call, (tree, path) -> {
            String dir = find(tree, path);
            if (dir == null) throw new FileNotFoundException(path + " does not exist.");
            JSArray entries = new JSArray();
            for (Item i : children(tree, path, dir)) {
                JSObject o = describe(i);
                o.put("name", i.name);
                entries.put(o);
            }
            return new JSObject().put("entries", entries);
        });
    }

    @PluginMethod
    public void stat(PluginCall call) {
        work(call, (tree, path) -> {
            Item i = item(tree, path);
            return i == null ? new JSObject() : new JSObject().put("stat", describe(i));
        });
    }

    @PluginMethod
    public void read(PluginCall call) {
        work(call, (tree, path) -> {
            String id = find(tree, path);
            if (id == null) throw new FileNotFoundException(path + " does not exist.");
            try (InputStream in = resolver().openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, id))) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[65536];
                for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
                return new JSObject().put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        work(call, (tree, path) -> {
            String id = find(tree, path);
            if (id == null) {
                int cut = path.lastIndexOf('/');
                String parent = folder(tree, cut < 0 ? "" : path.substring(0, cut));
                // A neutral type stops Android from adding its own file extension.
                id = create(tree, parent, "application/octet-stream", path.substring(cut + 1));
                known.put(key(tree, path), id);
            }
            try (OutputStream out = resolver().openOutputStream(DocumentsContract.buildDocumentUriUsingTree(tree, id), "wt")) {
                out.write(data);
            }
            return new JSObject();
        });
    }

    @PluginMethod
    public void mkdir(PluginCall call) {
        work(call, (tree, path) -> {
            folder(tree, path);
            return new JSObject();
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        work(call, (tree, path) -> {
            if (path.isEmpty()) throw new Exception("The project folder itself cannot be deleted.");
            String id = find(tree, path);
            if (id != null) DocumentsContract.deleteDocument(resolver(), DocumentsContract.buildDocumentUriUsingTree(tree, id));
            String gone = key(tree, path);
            known.keySet().removeIf(k -> k.equals(gone) || k.startsWith(gone + "/"));
            return new JSObject();
        });
    }

    // Capacitor calls plugins one at a time on a background thread, so `known` needs no lock.
    private void work(PluginCall call, Work w) {
        try {
            Uri tree = Uri.parse(new String(Base64.decode(call.getString("id", ""), Base64.URL_SAFE), StandardCharsets.UTF_8));
            String path = call.getString("path", "");
            for (String part : path.split("/")) if (part.equals("..") || part.equals(".")) throw new Exception("Bad path.");
            call.resolve(w.run(tree, path));
        } catch (SecurityException e) {
            call.reject("Asaf no longer has permission to use this folder. Open it again.");
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "This folder could not be used." : e.getMessage());
        }
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    private static String key(Uri tree, String path) {
        return tree + "|" + path;
    }

    private String nameOf(Uri tree) {
        Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        try (Cursor c = resolver().query(doc, new String[] { Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
            return c != null && c.moveToFirst() ? c.getString(0) : "Folder";
        }
    }

    private static final String[] COLUMNS = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED };

    private static Item from(Cursor c) {
        Item i = new Item();
        i.docId = c.getString(0);
        i.name = c.getString(1);
        i.dir = Document.MIME_TYPE_DIR.equals(c.getString(2));
        i.size = c.isNull(3) ? 0 : c.getLong(3);
        i.mtime = c.isNull(4) ? 0 : c.getLong(4);
        return i;
    }

    private List<Item> children(Uri tree, String path, String dirId) throws Exception {
        List<Item> out = new ArrayList<>();
        try (Cursor c = resolver().query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, dirId), COLUMNS, null, null, null)) {
            if (c == null) throw new Exception("This folder was moved, deleted or disconnected.");
            while (c.moveToNext()) {
                Item i = from(c);
                if (i.name == null) continue;
                known.put(key(tree, path.isEmpty() ? i.name : path + "/" + i.name), i.docId);
                out.add(i);
            }
        }
        return out;
    }

    private Item query(Uri tree, String docId) {
        try (Cursor c = resolver().query(DocumentsContract.buildDocumentUriUsingTree(tree, docId), COLUMNS, null, null, null)) {
            return c != null && c.moveToFirst() ? from(c) : null;
        } catch (SecurityException e) {
            throw e;
        } catch (Exception e) {
            // Providers throw when a document has gone.
            return null;
        }
    }

    private Item item(Uri tree, String path) throws Exception {
        String id = find(tree, path);
        return id == null ? null : query(tree, id);
    }

    /** The document id for a path, or null when nothing is there. */
    private String find(Uri tree, String path) throws Exception {
        if (path.isEmpty()) return DocumentsContract.getTreeDocumentId(tree);
        String k = key(tree, path);
        String hit = known.get(k);
        if (hit != null) {
            if (query(tree, hit) != null) return hit;
            known.keySet().removeIf(x -> x.equals(k) || x.startsWith(k + "/"));
        }
        int cut = path.lastIndexOf('/');
        String parentPath = cut < 0 ? "" : path.substring(0, cut);
        String parent = find(tree, parentPath);
        if (parent == null) return null;
        Item p = query(tree, parent);
        if (p == null || !p.dir) return null;
        String name = path.substring(cut + 1);
        for (Item i : children(tree, parentPath, parent)) if (i.name.equals(name)) return i.docId;
        return null;
    }

    /** Find a folder, making it and its parents if needed. */
    private String folder(Uri tree, String path) throws Exception {
        String id = find(tree, path);
        if (id != null) return id;
        int cut = path.lastIndexOf('/');
        String parent = folder(tree, cut < 0 ? "" : path.substring(0, cut));
        id = create(tree, parent, Document.MIME_TYPE_DIR, path.substring(cut + 1));
        known.put(key(tree, path), id);
        return id;
    }

    private String create(Uri tree, String parent, String type, String name) throws Exception {
        Uri made = DocumentsContract.createDocument(resolver(), DocumentsContract.buildDocumentUriUsingTree(tree, parent), type, name);
        if (made == null) throw new Exception("Android could not create " + name + " in this folder.");
        return DocumentsContract.getDocumentId(made);
    }

    private static JSObject describe(Item i) {
        return new JSObject().put("dir", i.dir).put("size", i.size).put("mtime", i.mtime);
    }
}
