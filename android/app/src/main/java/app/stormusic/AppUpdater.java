package app.stormusic;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Checks GitHub channel releases (stable/beta), downloads verified APKs, and opens Android Package Installer. */
final class AppUpdater {
    private static final String REPO = "Thomas4ugust0/Stormusic";
    private static final String MANIFEST_TEMPLATE = "https://github.com/" + REPO + "/releases/download/channel-%s/manifest.json";
    private static final String RELEASE_TAG_API_TEMPLATE = "https://api.github.com/repos/" + REPO + "/releases/tags/channel-%s";
    private static final String RELEASES_API = "https://api.github.com/repos/" + REPO + "/releases?per_page=10";
    private static final String RELEASES_PAGE = "https://github.com/" + REPO + "/releases";
    private static final int MAX_APK_BYTES = 200 * 1024 * 1024;
    private static final int MAX_JSON_BYTES = 512 * 1024;
    private static final Set<String> ALLOWED_HOSTS = new HashSet<>(Arrays.asList(
        "github.com",
        "api.github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
        "github-releases.githubusercontent.com"
    ));
    private static final Pattern VERSION_CODE_HINT = Pattern.compile("versionCode\\s*[:=]\\s*(\\d+)", Pattern.CASE_INSENSITIVE);
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private static final Object LOCK = new Object();
    private static String state = "idle";
    private static int percent = 0;
    private static long bytes = 0;
    private static long total = 0;
    private static String message = "";
    private static String activeUrl = "";
    private static String downloadedUrl = "";
    private static String targetVersion = "";

    static String normalizeChannel(String raw) {
        return "beta".equalsIgnoreCase(raw == null ? "" : raw.trim()) ? "beta" : "stable";
    }

    static boolean isAllowedUrl(String raw) {
        if (raw == null || raw.isEmpty() || raw.length() > 2048) return false;
        try {
            URI uri = URI.create(raw);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            String host = uri.getHost();
            if (host == null) return false;
            String lower = host.toLowerCase(Locale.ROOT);
            if (!ALLOWED_HOSTS.contains(lower)) return false;
            if ("github.com".equals(lower)) {
                String path = uri.getPath();
                return path != null && path.startsWith("/" + REPO + "/");
            }
            if ("api.github.com".equals(lower)) {
                String path = uri.getPath();
                return path != null && path.startsWith("/repos/" + REPO + "/");
            }
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    static String baseVersion(String raw) {
        if (raw == null) return "";
        return raw.trim().replaceFirst("-beta(?:\\.[A-Za-z0-9._-]+)?$", "");
    }

    static String evaluateStatus(int installedCode, String installedChannel, String targetChannel,
            int remoteCode, String installedVersion, String remoteVersion) {
        String installedCh = normalizeChannel(installedChannel);
        String targetCh = normalizeChannel(targetChannel);
        if (remoteCode > 0 && installedCode > 0) {
            if (remoteCode > installedCode) return "available";
            if (remoteCode == installedCode) {
                if (!targetCh.equals(installedCh)) return "available";
                // Same versionCode on the same channel means this exact build is already installed
                // (beta manifests append -beta.<sha> while BuildConfig.VERSION_NAME is the base semver).
                return "up_to_date";
            }
            if ("stable".equals(targetCh) && "beta".equals(installedCh)) return "downgrade_pending";
            return "up_to_date";
        }
        String instBase = baseVersion(installedVersion);
        String remBase = baseVersion(remoteVersion);
        if (!remBase.isEmpty() && !remBase.equals(instBase)) {
            return "available";
        }
        if (!targetCh.equals(installedCh)) return "available";
        return "up_to_date";
    }

    static JSONArray parseNotes(String rawBody) {
        JSONArray out = new JSONArray();
        if (rawBody == null || rawBody.trim().isEmpty()) return out;
        String[] lines = rawBody.split("\\r?\\n");
        for (String line : lines) {
            String trimmed = line.trim();
            if (trimmed.isEmpty()) continue;
            if (trimmed.startsWith("#")) continue;
            if (trimmed.startsWith("<!--") || trimmed.toLowerCase(Locale.ROOT).startsWith("sha256")) continue;
            trimmed = trimmed.replaceFirst("^[-*•+]\\s+", "").trim();
            if (trimmed.isEmpty()) continue;
            out.put(trimmed.length() > 220 ? trimmed.substring(0, 220) + "…" : trimmed);
            if (out.length() >= 12) break;
        }
        return out;
    }

    static JSONObject parseGitHubRelease(JSONArray releases, String rawChannel) throws Exception {
        String channel = normalizeChannel(rawChannel);
        JSONObject chosen = null;
        JSONObject fallback = null;
        for (int i = 0; i < releases.length(); i++) {
            JSONObject rel = releases.optJSONObject(i);
            if (rel == null || rel.optBoolean("draft")) continue;
            String apkUrl = "";
            long apkSize = 0;
            JSONArray assets = rel.optJSONArray("assets");
            if (assets != null) {
                for (int j = 0; j < assets.length(); j++) {
                    JSONObject asset = assets.optJSONObject(j);
                    if (asset == null) continue;
                    String name = asset.optString("name", "").toLowerCase(Locale.ROOT);
                    if (name.endsWith(".apk")) {
                        apkUrl = asset.optString("browser_download_url", "");
                        apkSize = asset.optLong("size", 0);
                        break;
                    }
                }
            }
            if (apkUrl.isEmpty()) continue;
            boolean prerelease = rel.optBoolean("prerelease");
            String tag = rel.optString("tag_name", "");
            boolean isBetaTag = prerelease || tag.toLowerCase(Locale.ROOT).contains("beta");
            if ("stable".equals(channel)) {
                if (!isBetaTag) { chosen = buildRemoteFromRelease(rel, channel, apkUrl, apkSize); break; }
            } else {
                if (isBetaTag) { chosen = buildRemoteFromRelease(rel, channel, apkUrl, apkSize); break; }
                if (fallback == null) fallback = buildRemoteFromRelease(rel, channel, apkUrl, apkSize);
            }
        }
        return chosen != null ? chosen : fallback;
    }

    private static JSONObject buildRemoteFromRelease(JSONObject rel, String channel, String apkUrl, long apkSize) throws Exception {
        String tag = rel.optString("tag_name", "").replaceFirst("^(channel-stable|channel-beta|v)", "");
        String name = rel.optString("name", "").trim();
        String body = rel.optString("body", "");
        int code = 0;
        Matcher m = VERSION_CODE_HINT.matcher(body);
        if (m.find()) {
            try { code = Integer.parseInt(m.group(1)); } catch (NumberFormatException ignored) { }
        }
        JSONObject remote = new JSONObject();
        remote.put("channel", channel);
        remote.put("version", tag.isEmpty() ? name : tag);
        remote.put("versionCode", code);
        remote.put("title", name.isEmpty() ? ("Stormusic " + tag) : name);
        remote.put("notes", parseNotes(body));
        remote.put("publishedAt", rel.optString("published_at", ""));
        remote.put("apkUrl", apkUrl);
        remote.put("apkSize", apkSize);
        remote.put("apkSha256", "");
        remote.put("releaseUrl", rel.optString("html_url", RELEASES_PAGE));
        return remote;
    }

    static JSONObject check(String rawChannel) throws Exception {
        String channel = normalizeChannel(rawChannel);
        JSONObject remote = fetchManifest(channel);
        JSONObject apiRemote = fetchChannelReleaseFromApi(channel);
        if (apiRemote != null && (remote == null || apiRemote.optInt("versionCode", 0) > remote.optInt("versionCode", 0))) {
            remote = apiRemote;
        }
        if (remote == null) {
            remote = fetchFromReleasesApi(channel);
        }
        JSONObject out = new JSONObject();
        out.put("channel", channel);
        out.put("installedVersion", BuildConfig.VERSION_NAME);
        out.put("installedVersionCode", BuildConfig.VERSION_CODE);
        out.put("installedChannel", normalizeChannel(BuildConfig.APP_CHANNEL));
        out.put("checkedAt", System.currentTimeMillis());
        if (remote == null) {
            out.put("status", "up_to_date");
            out.put("remote", JSONObject.NULL);
            return out;
        }
        String status = evaluateStatus(
            BuildConfig.VERSION_CODE,
            BuildConfig.APP_CHANNEL,
            channel,
            remote.optInt("versionCode", 0),
            BuildConfig.VERSION_NAME,
            remote.optString("version", "")
        );
        if ("up_to_date".equals(status)) {
            synchronized (LOCK) {
                if (!"downloading".equals(state) && !"verifying".equals(state)) {
                    state = "idle";
                    percent = 0;
                    bytes = 0;
                    total = 0;
                    message = "";
                }
            }
        }
        out.put("status", status);
        out.put("remote", remote);
        return out;
    }

    private static String withCacheBust(String url) {
        String sep = url.contains("?") ? "&" : "?";
        return url + sep + "t=" + System.currentTimeMillis();
    }

    private static JSONObject fetchManifest(String channel) {
        try {
            String raw = httpGetString(withCacheBust(String.format(Locale.ROOT, MANIFEST_TEMPLATE, channel)), false);
            if (raw == null) return null;
            JSONObject json = new JSONObject(raw);
            String apkUrl = json.optString("apkUrl", "");
            if (!isAllowedUrl(apkUrl)) return null;
            if (!json.has("releaseUrl")) json.put("releaseUrl", RELEASES_PAGE);
            if (!json.has("notes")) json.put("notes", new JSONArray());
            return json;
        } catch (Exception ignored) {
            return null;
        }
    }

    /** Queries the uncached GitHub tag API directly so brand-new releases appear immediately even if CDN caches manifest.json. */
    private static JSONObject fetchChannelReleaseFromApi(String channel) {
        try {
            String raw = httpGetString(withCacheBust(String.format(Locale.ROOT, RELEASE_TAG_API_TEMPLATE, channel)), true);
            if (raw == null) return null;
            JSONObject rel = new JSONObject(raw);
            if (rel.optBoolean("draft")) return null;
            JSONArray assets = rel.optJSONArray("assets");
            String manifestApiUrl = "";
            String apkUrl = "";
            long apkSize = 0;
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset == null) continue;
                    String name = asset.optString("name", "").toLowerCase(Locale.ROOT);
                    if ("manifest.json".equals(name)) {
                        manifestApiUrl = asset.optString("browser_download_url", "");
                    } else if (name.endsWith(".apk") && apkUrl.isEmpty()) {
                        apkUrl = asset.optString("browser_download_url", "");
                        apkSize = asset.optLong("size", 0);
                    }
                }
            }
            JSONObject fromRelease = apkUrl.isEmpty() ? null : buildRemoteFromRelease(rel, channel, apkUrl, apkSize);
            if (!manifestApiUrl.isEmpty() && isAllowedUrl(manifestApiUrl)) {
                String updatedAt = rel.optString("published_at", String.valueOf(System.currentTimeMillis()));
                String manifestRaw = httpGetString(manifestApiUrl + "?t=" + System.currentTimeMillis() + "&v=" + Uri.encode(updatedAt), false);
                if (manifestRaw != null) {
                    JSONObject parsed = new JSONObject(manifestRaw);
                    if (isAllowedUrl(parsed.optString("apkUrl", ""))) {
                        if (!parsed.has("releaseUrl")) parsed.put("releaseUrl", RELEASES_PAGE);
                        if (!parsed.has("notes")) parsed.put("notes", new JSONArray());
                        if (fromRelease == null || parsed.optInt("versionCode", 0) >= fromRelease.optInt("versionCode", 0)) {
                            return parsed;
                        }
                    }
                }
            }
            return fromRelease;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static JSONObject fetchFromReleasesApi(String channel) throws Exception {
        String raw = httpGetString(withCacheBust(RELEASES_API), true);
        if (raw == null) return null;
        return parseGitHubRelease(new JSONArray(raw), channel);
    }

    private static String httpGetString(String rawUrl, boolean githubApi) throws IOException {
        HttpURLConnection conn = openFollowed(rawUrl, githubApi);
        try {
            int code = conn.getResponseCode();
            if (code == 404) return null;
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192];
                int read;
                int totalRead = 0;
                while ((read = in.read(buf)) != -1) {
                    totalRead += read;
                    if (totalRead > MAX_JSON_BYTES) throw new IOException("Resposta grande demais.");
                    out.write(buf, 0, read);
                }
                return out.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            conn.disconnect();
        }
    }

    private static HttpURLConnection openFollowed(String startUrl, boolean githubApi) throws IOException {
        String current = startUrl;
        for (int hops = 0; hops < 5; hops++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "Stormusic-Android/" + BuildConfig.VERSION_NAME);
            conn.setRequestProperty("Cache-Control", "no-cache, no-store, max-age=0");
            conn.setRequestProperty("Pragma", "no-cache");
            if (githubApi) conn.setRequestProperty("Accept", "application/vnd.github+json");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || !isAllowedUrl(location)) {
                    throw new IOException("Redirecionamento inválido.");
                }
                current = location;
                continue;
            }
            return conn;
        }
        throw new IOException("Muitos redirecionamentos.");
    }

    static JSONObject status(Context context) {
        JSONObject out = new JSONObject();
        synchronized (LOCK) {
            try {
                out.put("state", state);
                out.put("percent", percent);
                out.put("bytes", bytes);
                out.put("total", total);
                out.put("message", message);
                out.put("targetVersion", targetVersion);
                out.put("canInstall", Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                    || context.getPackageManager().canRequestPackageInstalls());
            } catch (Exception ignored) { }
        }
        return out;
    }

    static JSONObject startInstall(Context context, JSONObject request) throws Exception {
        String apkUrl = request.optString("apkUrl", "").trim();
        String expectedSha = request.optString("apkSha256", "").trim().toLowerCase(Locale.ROOT);
        String version = request.optString("version", "").trim();
        if (!isAllowedUrl(apkUrl)) {
            throw new IllegalArgumentException("URL de atualização inválida.");
        }
        Context appContext = context.getApplicationContext();
        File dir = new File(appContext.getCacheDir(), "updates");
        File apkFile = new File(dir, "stormusic-update.apk");

        String cacheKey = apkUrl + "|" + expectedSha + "|" + version;
        synchronized (LOCK) {
            if ("downloading".equals(state) || "verifying".equals(state)) {
                return status(appContext);
            }
            if (!expectedSha.isEmpty() && cacheKey.equals(downloadedUrl) && apkFile.isFile() && apkFile.length() > 0) {
                launchInstallerLocked(appContext, apkFile);
                return status(appContext);
            }
            state = "downloading";
            percent = 0;
            bytes = 0;
            total = Math.max(0, request.optLong("apkSize", 0));
            message = "Baixando atualização…";
            activeUrl = apkUrl;
            targetVersion = version;
        }

        EXECUTOR.execute(() -> downloadAndInstall(appContext, apkUrl, expectedSha, cacheKey, apkFile));
        return status(appContext);
    }

    private static void downloadAndInstall(Context context, String apkUrl, String expectedSha, String cacheKey, File apkFile) {
        File dir = apkFile.getParentFile();
        File partFile = new File(dir, "stormusic-update.apk.part");
        try {
            if (dir != null && !dir.exists() && !dir.mkdirs()) {
                throw new IOException("Não foi possível preparar a pasta de atualização.");
            }
            if (partFile.exists()) partFile.delete();
            HttpURLConnection conn = openFollowed(withCacheBust(apkUrl), false);
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            try {
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) throw new IOException("Falha ao baixar APK (HTTP " + code + ").");
                long contentLength = conn.getContentLengthLong();
                if (contentLength > MAX_APK_BYTES) throw new IOException("Arquivo APK excede o limite permitido.");
                synchronized (LOCK) {
                    if (contentLength > 0) total = contentLength;
                }
                long count = 0;
                byte[] header = new byte[4];
                int headerFilled = 0;
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(partFile)) {
                    byte[] buf = new byte[32768];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        if (headerFilled < 4) {
                            int copy = Math.min(4 - headerFilled, read);
                            System.arraycopy(buf, 0, header, headerFilled, copy);
                            headerFilled += copy;
                        }
                        out.write(buf, 0, read);
                        sha.update(buf, 0, read);
                        count += read;
                        if (count > MAX_APK_BYTES) throw new IOException("Arquivo APK excede o limite permitido.");
                        synchronized (LOCK) {
                            bytes = count;
                            if (total > 0) percent = (int) Math.min(100, (count * 100L) / total);
                        }
                    }
                    out.getFD().sync();
                }
                if (headerFilled < 4 || header[0] != 'P' || header[1] != 'K' || header[2] != 3 || header[3] != 4) {
                    throw new IOException("O arquivo baixado não é um APK válido.");
                }
                if (contentLength > 0 && count != contentLength) {
                    throw new IOException("Download incompleto. Tente novamente.");
                }
            } finally {
                conn.disconnect();
            }

            synchronized (LOCK) {
                state = "verifying";
                percent = 100;
                message = "Verificando integridade do pacote…";
            }
            if (!expectedSha.isEmpty()) {
                String actualSha = toHex(sha.digest());
                if (!expectedSha.equalsIgnoreCase(actualSha)) {
                    throw new IOException("Verificação SHA-256 falhou. Download descartado por segurança.");
                }
            }
            if (apkFile.exists()) apkFile.delete();
            if (!partFile.renameTo(apkFile)) {
                throw new IOException("Não foi possível finalizar o arquivo de atualização.");
            }

            synchronized (LOCK) {
                downloadedUrl = cacheKey;
                launchInstallerLocked(context, apkFile);
            }
        } catch (Exception failure) {
            partFile.delete();
            synchronized (LOCK) {
                state = "error";
                message = failure.getMessage() != null ? failure.getMessage() : "Falha ao baixar a atualização.";
            }
        }
    }

    private static void launchInstallerLocked(Context context, File apkFile) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !context.getPackageManager().canRequestPackageInstalls()) {
            state = "permission_required";
            percent = 100;
            message = "Permita instalar apps desta fonte para concluir a atualização.";
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { context.startActivity(settings); } catch (Exception ignored) { }
            return;
        }
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apkFile);
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(install);
        state = "ready";
        percent = 100;
        message = "Instalador do Android aberto. Confirme a atualização na tela.";
    }

    private static String toHex(byte[] data) {
        StringBuilder sb = new StringBuilder(data.length * 2);
        for (byte b : data) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }
}
