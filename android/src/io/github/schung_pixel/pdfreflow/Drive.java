package io.github.schung_pixel.pdfreflow;

import android.accounts.Account;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.util.Base64;
import android.util.Log;

import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.auth.api.identity.RevokeAccessRequest;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * 구글 드라이브와 주고받는 일. 무엇을 언제 올리고 지울지는 js/drive.js가 정한다(주고받는 말도 그 파일 머리에 있다).
 * 토큰은 여기서만 쓰고 웹 화면에 넘기지 않으며, API 주소 밖으로는 보내지 않는다.
 * 권한은 drive.file 하나라서 이 앱이 만든 파일만 보인다.
 */
final class Drive {
    static final int AUTH = 3;
    private static final String TAG = "pdfreflow";
    private static final String API = "https://www.googleapis.com";
    private static final Scope SCOPE = new Scope("https://www.googleapis.com/auth/drive.file");
    private static final String FOLDER = "application/vnd.google-apps.folder";
    private static final String FIELDS = "id,createdTime,size,md5Checksum,appProperties";
    private static final int SMALL = 5 << 20; // 이보다 크면 나눠 올리기(resumable)를 쓴다.

    private static final class Fail extends Exception {
        final String code;

        Fail(String code, String message) {
            super(message);
            this.code = code;
        }

        Fail(String code) {
            this(code, code);
        }
    }

    private static final class Expired extends Exception {}

    private interface Job {
        Object run() throws Exception;
    }

    private interface Authed<T> {
        T run(String token) throws Exception;
    }

    private static final Object PENDING = new Object(); // 계정 창의 답을 기다린다.
    private static final ScheduledExecutorService CLOCK = Executors.newSingleThreadScheduledExecutor();

    private final Activity activity;
    private final Consumer<String> page; // 웹 화면에서 실행할 JavaScript
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final SharedPreferences prefs;
    private final String mark; // 시험용 빌드가 만든 파일은 배포용과 섞이지 않게 표시를 붙인다.
    private final Map<String, String> folders = new HashMap<>();
    private File staged; // 올릴 내용을 웹 화면에서 조각으로 받는 파일
    private OutputStream staging;
    private volatile int asking; // 계정 창을 띄운 요청 번호

    Drive(Activity activity, Consumer<String> page) {
        this.activity = activity;
        this.page = page;
        prefs = activity.getSharedPreferences("drive", Activity.MODE_PRIVATE);
        mark = (activity.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0 ? "test-" : "";
    }

    // 주고받는 중인 파일을 두는 곳. 받은 것은 웹 화면이 /drive/이름으로 읽는다.
    static File dir(Activity activity) {
        File dir = new File(activity.getCacheDir(), "drive");
        dir.mkdirs();
        return dir;
    }

    static void clear(Activity activity) {
        File[] files = dir(activity).listFiles();
        if (files != null) for (File f : files) f.delete();
    }

    void close() {
        worker.shutdown();
    }

    String network() {
        ConnectivityManager manager = activity.getSystemService(ConnectivityManager.class);
        NetworkCapabilities c = manager.getNetworkCapabilities(manager.getActiveNetwork());
        if (c == null || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) return "none";
        return c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) ? "wifi" : "mobile";
    }

    synchronized void begin() throws IOException {
        if (staging != null) {
            staging.close(); // 올리지 않고 만 것
            staged.delete();
        }
        staged = new File(dir(activity), "up-" + System.nanoTime());
        staging = new FileOutputStream(staged);
    }

    synchronized void chunk(String base64) throws IOException {
        staging.write(Base64.decode(base64, Base64.DEFAULT));
    }

    private synchronized File take() {
        File file = staged;
        try {
            if (staging != null) staging.close();
        } catch (IOException e) {
            Log.e(TAG, "올릴 파일 닫기 실패", e);
            file = null;
        }
        staging = null;
        staged = null;
        return file;
    }

    void call(int id, String op, String json) {
        File body = "upload".equals(op) ? take() : null;
        run(id, () -> {
            JSONObject args = new JSONObject(json);
            switch (op) {
                case "connect": return connect(id);
                case "disconnect": return disconnect();
                case "list": return authed(this::list);
                case "upload":
                    if (body == null) throw new Fail("other", "올릴 내용이 없습니다.");
                    try {
                        return authed(token -> upload(token, body, args));
                    } finally {
                        body.delete();
                    }
                case "download": return authed(token -> download(token, args.getString("id")));
                case "drop": return drop(args.getString("path"));
                case "trash": return authed(token -> trash(token, args.getString("id")));
                default: throw new Fail("other", "모르는 요청: " + op);
            }
        });
    }

    // 모든 요청에 답은 꼭 한 번 간다. 답이 없으면 웹 화면이 '저장 중'에 머문다.
    private void run(int id, Job job) {
        worker.execute(() -> {
            try {
                Object value = job.run();
                if (value != PENDING) reply(id, "value", value == null ? JSONObject.NULL : value);
            } catch (Throwable e) {
                Log.e(TAG, "드라이브 요청 실패", e);
                Fail fail = why(e);
                reply(id, "error", fail.code, fail.getMessage());
            }
        });
    }

    private Fail why(Throwable e) {
        if (e instanceof ExecutionException && e.getCause() != null) e = e.getCause();
        if (e instanceof Fail) return (Fail) e;
        boolean cancelled = e instanceof ApiException && ((ApiException) e).getStatusCode() == CommonStatusCodes.CANCELED;
        // 연결이 없으면 라이브러리가 어떤 오류를 내든 '연결 없음'이다.
        if (!cancelled && "none".equals(network())) return new Fail("offline");
        if (e instanceof ApiException) {
            switch (((ApiException) e).getStatusCode()) {
                case CommonStatusCodes.CANCELED: return new Fail("cancelled");
                case CommonStatusCodes.NETWORK_ERROR: return new Fail("offline");
                case CommonStatusCodes.SIGN_IN_REQUIRED:
                case CommonStatusCodes.RESOLUTION_REQUIRED: return new Fail("auth");
                case CommonStatusCodes.DEVELOPER_ERROR: return new Fail("setup", "구글에 등록한 앱 정보가 이 앱과 맞지 않습니다.");
                default: return new Fail("other", "구글 로그인에 실패했습니다. (" + ((ApiException) e).getStatusCode() + ")");
            }
        }
        // 연결이 없는 것은 실패로 치지 않는다. 연결은 있는데 답이 없으면 서버 탓으로 보고 다시 한다.
        if (e instanceof IOException) {
            return e instanceof UnknownHostException || e instanceof ConnectException ? new Fail("offline") : new Fail("server");
        }
        return new Fail("other");
    }

    private void reply(int id, String key, Object value) {
        reply(id, key, value, null);
    }

    private void reply(int id, String key, Object value, String message) {
        try {
            JSONObject o = new JSONObject().put(key, value);
            if (message != null) o.put("message", message);
            String js = "window.pdfDrive?.(" + id + "," + o + ")";
            activity.runOnUiThread(() -> page.accept(js));
        } catch (JSONException e) {
            Log.e(TAG, "답 만들기 실패", e);
        }
    }

    // ── 구글 계정 ──
    private AuthorizationClient client() {
        return Identity.getAuthorizationClient(activity);
    }

    private static <T> T await(Task<T> task) throws Exception {
        return Tasks.await(task, 60, TimeUnit.SECONDS);
    }

    private static AuthorizationRequest request(String email) {
        AuthorizationRequest.Builder b = AuthorizationRequest.builder().setRequestedScopes(Collections.singletonList(SCOPE));
        if (email != null) b.setAccount(new Account(email, "com.google"));
        return b.build();
    }

    // 계정 창은 연결할 때만 띄운다.
    private Object connect(int id) throws Exception {
        AuthorizationResult result = await(client().authorize(request(null)));
        if (!result.hasResolution()) return connected(result);
        if (asking != 0) reply(asking, "error", "cancelled", null);
        asking = id;
        activity.runOnUiThread(() -> {
            try {
                activity.startIntentSenderForResult(result.getPendingIntent().getIntentSender(), AUTH, null, 0, 0, 0);
            } catch (Exception e) {
                Log.e(TAG, "계정 창을 열지 못함", e);
                asking = 0;
                reply(id, "error", "other", "계정 창을 열지 못했습니다.");
            }
        });
        return PENDING;
    }

    void answered(int resultCode, Intent data) {
        int id = asking;
        asking = 0;
        if (id == 0) return;
        run(id, () -> {
            if (data == null) throw new Fail("cancelled");
            // 그냥 닫은 것과 등록이 잘못된 것을 가리려면 창이 준 답을 읽어야 한다.
            AuthorizationResult result = client().getAuthorizationResultFromIntent(data);
            if (resultCode != Activity.RESULT_OK) throw new Fail("cancelled");
            return connected(result);
        });
    }

    private Object connected(AuthorizationResult result) throws Exception {
        String token = result.getAccessToken();
        if (token == null || !result.getGrantedScopes().contains(SCOPE.getScopeUri())) {
            throw new Fail("denied", "드라이브 사용을 허용하지 않아 연결하지 못했습니다.");
        }
        HttpURLConnection c = open("GET", API + "/drive/v3/about?fields=user(emailAddress)", token);
        String email;
        try {
            email = json(c).getJSONObject("user").getString("emailAddress");
        } catch (Expired e) {
            throw new Fail("auth");
        }
        folders.clear();
        prefs.edit().putString("account", email).apply();
        return new JSONObject().put("email", email);
    }

    private String token() throws Exception {
        String email = prefs.getString("account", null);
        if (email == null) throw new Fail("auth");
        AuthorizationResult result = await(client().authorize(request(email)));
        if (result.hasResolution() || result.getAccessToken() == null) throw new Fail("auth");
        return result.getAccessToken();
    }

    // 토큰이 낡았다고 하면 버리고 한 번만 다시 한다.
    private <T> T authed(Authed<T> work) throws Exception {
        String token = token();
        try {
            return work.run(token);
        } catch (Expired e) {
            await(client().clearToken(ClearTokenRequest.builder().setToken(token).build()));
            try {
                return work.run(token());
            } catch (Expired again) {
                throw new Fail("auth");
            }
        }
    }

    private Object disconnect() throws Fail {
        String email = prefs.getString("account", null);
        if (email != null) {
            try {
                await(client().revokeAccess(RevokeAccessRequest.builder()
                        .setAccount(new Account(email, "com.google")).setScopes(Collections.singletonList(SCOPE)).build()));
            } catch (Exception e) {
                Log.e(TAG, "권한 거두기 실패", e);
                // 연결이 없어 못 거둔 것은 알리고, 그 밖(계정을 이미 지운 것 따위)에는 이 폰에서만 잊는다.
                if ("none".equals(network())) throw new Fail("offline");
            }
        }
        folders.clear();
        prefs.edit().remove("account").apply();
        return null;
    }

    // ── 통신 ──
    private static HttpURLConnection open(String method, String url, String token) throws IOException {
        if (!url.startsWith(API + "/")) throw new IOException("허용하지 않는 주소");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20_000);
        c.setReadTimeout(60_000);
        c.setInstanceFollowRedirects(false); // 다른 주소로 넘기는 답은 따라가지 않는다.
        c.setRequestMethod(method);
        c.setRequestProperty("Authorization", "Bearer " + token);
        return c;
    }

    private static HttpURLConnection send(HttpURLConnection c, String type, byte[] body) throws IOException {
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", type);
        c.setFixedLengthStreamingMode(body.length);
        try (OutputStream out = c.getOutputStream()) {
            out.write(body);
        }
        return c;
    }

    private static void check(HttpURLConnection c) throws Exception {
        int status = c.getResponseCode();
        if (status / 100 == 2) return;
        String body = "";
        try (InputStream in = c.getErrorStream()) {
            if (in != null) body = text(in);
        }
        Log.e(TAG, "드라이브 응답 " + status + " " + body);
        if (status == 401) throw new Expired();
        if (status == 404) throw new Fail("gone", "드라이브에서 파일을 찾지 못했습니다.");
        if (status == 429 || status >= 500) throw new Fail("server");
        if (status == 403) {
            if (body.contains("storageQuotaExceeded")) throw new Fail("quota");
            if (body.contains("ateLimitExceeded")) throw new Fail("server"); // rateLimit, userRateLimit
            if (body.contains("accessNotConfigured") || body.contains("SERVICE_DISABLED")) throw new Fail("disabled");
            if (body.contains("insufficient")) throw new Fail("auth");
        }
        throw new Fail("other", "드라이브가 요청을 받지 않았습니다. (" + status + ")");
    }

    private static String text(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        copy(in, out);
        return out.toString("UTF-8");
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[1 << 16];
        for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
    }

    // 보낼 때에는 시간 제한이 따로 없어, 60초 동안 나아가지 않으면 연결을 끊는다.
    private static void pour(HttpURLConnection c, InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[1 << 16];
        ScheduledFuture<?> stop = CLOCK.schedule(c::disconnect, 60, TimeUnit.SECONDS);
        try {
            for (int n; (n = in.read(buf)) > 0; ) {
                out.write(buf, 0, n);
                stop.cancel(false);
                stop = CLOCK.schedule(c::disconnect, 60, TimeUnit.SECONDS);
            }
            out.flush();
        } finally {
            stop.cancel(false);
        }
    }

    private static JSONObject json(HttpURLConnection c) throws Exception {
        check(c);
        try (InputStream in = c.getInputStream()) {
            return new JSONObject(text(in));
        }
    }

    private static String encode(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (java.io.UnsupportedEncodingException e) {
            throw new AssertionError(e);
        }
    }

    // 지워지지 않은 파일 가운데 조건에 맞는 것. 여러 쪽이면 다 읽는다.
    private static List<JSONObject> query(String token, String condition) throws Exception {
        List<JSONObject> all = new ArrayList<>();
        String next = null;
        do {
            String url = API + "/drive/v3/files?pageSize=1000&fields=" + encode("nextPageToken,files(" + FIELDS + ")")
                    + "&q=" + encode("trashed=false" + (condition == null ? "" : " and " + condition))
                    + (next == null ? "" : "&pageToken=" + encode(next));
            JSONObject page = json(open("GET", url, token));
            JSONArray files = page.getJSONArray("files");
            for (int i = 0; i < files.length(); i++) all.add(files.getJSONObject(i));
            next = page.optString("nextPageToken", "");
            if (next.isEmpty()) next = null;
        } while (next != null);
        return all;
    }

    // 드라이브의 파일 정보를 js가 아는 모양으로. 이 빌드의 백업이 아니면 null.
    private JSONObject entry(JSONObject file) throws JSONException {
        JSONObject props = file.optJSONObject("appProperties");
        String kind = props == null ? "" : props.optString("kind");
        if (!kind.equals(mark + "notes") && !kind.equals(mark + "doc")) return null;
        JSONObject own = new JSONObject();
        for (Iterator<String> keys = props.keys(); keys.hasNext(); ) {
            String key = keys.next();
            own.put(key, props.getString(key));
        }
        own.put("kind", kind.substring(mark.length()));
        return new JSONObject().put("id", file.getString("id"))
                .put("created", Instant.parse(file.getString("createdTime")).toEpochMilli()).put("props", own);
    }

    private JSONArray list(String token) throws Exception {
        JSONArray list = new JSONArray();
        for (JSONObject file : query(token, null)) {
            JSONObject entry = entry(file);
            if (entry != null) list.put(entry);
        }
        return list;
    }

    // 'Read 백업' 폴더와 그 안의 '주석', '문서'. 이름이 아니라 표시로 찾아, 옮기거나 이름을 바꿔도 이어 쓴다.
    private String folder(String token, String role) throws Exception {
        String known = folders.get(role);
        if (known != null) {
            // 그 사이에 휴지통에 넣었으면 그 안에 올려도 오류가 나지 않아, 쓰기 전에 살핀다.
            if (alive(token, known)) return known;
            folders.clear();
        }
        List<JSONObject> found = query(token, "mimeType='" + FOLDER + "'"
                + " and appProperties has { key='kind' and value='" + mark + "folder' }"
                + " and appProperties has { key='role' and value='" + role + "' }");
        String id;
        if (!found.isEmpty()) {
            id = found.get(0).getString("id");
        } else {
            String name = role.equals("notes") ? "주석" : role.equals("docs") ? "문서"
                    : mark.isEmpty() ? "Read 백업" : "Read 백업 (시험)";
            JSONObject meta = new JSONObject().put("name", name).put("mimeType", FOLDER)
                    .put("appProperties", new JSONObject().put("kind", mark + "folder").put("role", role));
            if (!role.equals("root")) meta.put("parents", new JSONArray().put(folder(token, "root")));
            id = json(send(open("POST", API + "/drive/v3/files?fields=id", token), "application/json; charset=UTF-8",
                    meta.toString().getBytes(StandardCharsets.UTF_8))).getString("id");
        }
        folders.put(role, id);
        return id;
    }

    // 지웠거나 휴지통에 있는지. 윗 폴더를 휴지통에 넣어도 trashed가 된다.
    private static boolean alive(String token, String fileId) throws Exception {
        try {
            return !json(open("GET", API + "/drive/v3/files/" + id(fileId) + "?fields=trashed", token)).optBoolean("trashed");
        } catch (Fail e) {
            if (e.code.equals("gone")) return false;
            throw e;
        }
    }

    private JSONObject upload(String token, File body, JSONObject args) throws Exception {
        String role = args.getString("folder").equals("notes") ? "notes" : "docs";
        JSONObject props = new JSONObject(args.getJSONObject("props").toString());
        props.put("kind", mark + props.getString("kind"));
        String name = args.getString("name");
        JSONObject meta = new JSONObject().put("name", name).put("appProperties", props);
        JSONObject made;
        try {
            made = put(token, body, meta.put("parents", new JSONArray().put(folder(token, role))), MainActivity.mime(name));
        } catch (Fail e) {
            if (!e.code.equals("gone")) throw e;
            folders.clear(); // 그 사이에 폴더를 지웠다.
            made = put(token, body, meta.put("parents", new JSONArray().put(folder(token, role))), MainActivity.mime(name));
        }
        // 올라간 것이 보낸 것과 같은지 본다.
        if (made.optLong("size", -1) != body.length() || !made.optString("md5Checksum").equals(md5(body))) {
            trash(token, made.getString("id"));
            throw new Fail("server");
        }
        return entry(made);
    }

    private static JSONObject put(String token, File body, JSONObject meta, String type) throws Exception {
        String url = API + "/upload/drive/v3/files?fields=" + encode(FIELDS) + "&uploadType=";
        byte[] info = meta.toString().getBytes(StandardCharsets.UTF_8);
        long size = body.length();
        if (size <= SMALL) {
            String boundary = "read-" + UUID.randomUUID();
            byte[] head = ("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + meta
                    + "\r\n--" + boundary + "\r\nContent-Type: " + type + "\r\n\r\n").getBytes(StandardCharsets.UTF_8);
            byte[] tail = ("\r\n--" + boundary + "--").getBytes(StandardCharsets.UTF_8);
            HttpURLConnection c = open("POST", url + "multipart", token);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "multipart/related; boundary=" + boundary);
            c.setFixedLengthStreamingMode(head.length + size + tail.length);
            try (OutputStream out = c.getOutputStream(); InputStream in = new FileInputStream(body)) {
                out.write(head);
                pour(c, in, out);
                out.write(tail);
            }
            return json(c);
        }
        HttpURLConnection start = open("POST", url + "resumable", token);
        start.setRequestProperty("X-Upload-Content-Type", type);
        start.setRequestProperty("X-Upload-Content-Length", String.valueOf(size));
        check(send(start, "application/json; charset=UTF-8", info));
        String session = start.getHeaderField("Location");
        if (session == null) throw new Fail("server");
        HttpURLConnection c = open("PUT", session, token);
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", type);
        c.setFixedLengthStreamingMode(size);
        try (OutputStream out = c.getOutputStream(); InputStream in = new FileInputStream(body)) {
            pour(c, in, out);
        }
        return json(c);
    }

    private static String md5(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("MD5");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) digest.update(buf, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : digest.digest()) hex.append(String.format("%02x", b & 0xff));
        return hex.toString();
    }

    private static String id(String value) throws Fail {
        if (!value.matches("[A-Za-z0-9_-]+")) throw new Fail("other", "잘못된 파일 번호");
        return value;
    }

    private JSONObject download(String token, String fileId) throws Exception {
        HttpURLConnection c = open("GET", API + "/drive/v3/files/" + id(fileId) + "?alt=media", token);
        check(c);
        File to = new File(dir(activity), String.valueOf(System.nanoTime()));
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(to)) {
            copy(in, out);
        } catch (IOException e) {
            boolean full = to.getParentFile().getUsableSpace() < 10 << 20;
            to.delete();
            if (full) throw new Fail("phone");
            throw e;
        }
        return new JSONObject().put("path", "/drive/" + to.getName());
    }

    private Object drop(String path) {
        if (path.matches("/drive/\\d+")) new File(dir(activity), path.substring("/drive/".length())).delete();
        return null;
    }

    // 휴지통으로 보낸다. 이미 없으면 된 것이다.
    private Object trash(String token, String fileId) throws Exception {
        try {
            json(send(open("PATCH", API + "/drive/v3/files/" + id(fileId) + "?fields=id", token), "application/json; charset=UTF-8",
                    "{\"trashed\":true}".getBytes(StandardCharsets.UTF_8)));
        } catch (Fail e) {
            if (!e.code.equals("gone")) throw e;
        }
        return null;
    }
}
