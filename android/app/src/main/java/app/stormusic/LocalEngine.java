package app.stormusic;

import android.content.Context;
import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

final class LocalEngine {
    static final class TrackUnavailableException extends IOException {
        TrackUnavailableException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    static final class ExtractionFailedException extends IOException {
        ExtractionFailedException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    private static final Executor REQUESTS = executor(2, 32);
    private static final Executor RESOLVE = executor(2, 16);
    private static final Executor PREFETCH = new ThreadPoolExecutor(
        1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(8), new ThreadPoolExecutor.DiscardOldestPolicy());
    private static final Executor SEARCH = executor(2, 16);
    private static final Executor RELATED = executor(2, 16);

    private static Executor executor(int threads, int capacity) {
        return new ThreadPoolExecutor(threads, threads, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(capacity));
    }

    static Executor executorFor(String path) {
        if (path.startsWith("/api/v1/audio/search?") || path.startsWith("/api/v1/audio/artists?")) return SEARCH;
        if (path.startsWith("/api/v1/audio/related?")) return RELATED;
        if (path.startsWith("/api/resolve/")) return RESOLVE;
        if (path.equals("/api/v1/prefetch")) return PREFETCH;
        return REQUESTS;
    }

    static Executor prefetchExecutor() {
        return PREFETCH;
    }

    private static PyObject engine;

    private static synchronized PyObject instance(Context context) {
        if (engine == null) {
            if (!Python.isStarted()) Python.start(new AndroidPlatform(context.getApplicationContext()));
            File directory = new File(context.getFilesDir(), "audio");
            File quickjs = new File(context.getApplicationInfo().nativeLibraryDir, "libqs.so");
            engine = Python.getInstance().getModule("stormusic_engine").get("Engine")
                .call(directory.getAbsolutePath(), quickjs.getAbsolutePath());
            RELATED.execute(() -> {
                try { Python.getInstance().getModule("yt_dlp.extractor.youtube"); }
                catch (RuntimeException error) { android.util.Log.w("Stormusic", "Falha ao preparar o extrator", error); }
            });
        }
        return engine;
    }

    static JSONObject request(Context context, String path, String method, String body) throws Exception {
        JSONObject response = new JSONObject(instance(context).callAttr("request_json", path, method, body).toString());
        if ("/health".equals(path) && response.getInt("status") == 200) {
            JSONObject health = response.getJSONObject("body");
            health.put("app_version", BuildConfig.VERSION_NAME);
            health.put("app_version_code", BuildConfig.VERSION_CODE);
            health.put("app_channel", BuildConfig.APP_CHANNEL);
        }
        int status = response.optInt("status", 0);
        if (status >= 200 && status < 300) {
            boolean startsBackground =
                ("/api/v1/library/run".equals(path) && "POST".equals(method))
                || ("/api/v1/plan".equals(path) && "PUT".equals(method) && body != null && body.contains("\"immediate\":true"))
                || ("/api/v1/spotify/sync/enqueue".equals(path) && "POST".equals(method))
                || ("/api/v1/spotify/sync/resume".equals(path) && "POST".equals(method))
                || ("/api/v1/spotify/sync/prioritize".equals(path) && "POST".equals(method));
            if (startsBackground) {
                BackgroundSyncService.ensureRunning(context);
            }
        }
        return response;
    }

    static JSONObject backgroundStatus(Context context) {
        try {
            return new JSONObject(instance(context).callAttr("background_status_json").toString());
        } catch (Exception failure) {
            return null;
        }
    }

    static JSONObject resolve(Context context, String id, boolean refresh, boolean localOnly) throws IOException {
        try {
            return new JSONObject(instance(context).callAttr("resolve_json", id, refresh, localOnly).toString());
        } catch (Exception failure) {
            String message = failure.getMessage();
            if (message != null && message.contains("TrackUnavailable")) {
                throw new TrackUnavailableException("Faixa indisponível", failure);
            }
            if (message != null && message.contains("NetworkError")) {
                throw new IOException("Falha de rede no motor Android", failure);
            }
            // The Python engine already exhausted its multi-client fallback cascade.
            throw new ExtractionFailedException("Faixa não pôde ser resolvida no motor Android", failure);
        }
    }

    static void markUnplayable(Context context, String id) {
        try {
            instance(context).callAttr("mark_unplayable", id);
        } catch (Exception failure) {
            android.util.Log.w("Stormusic", "Falha ao registrar faixa indisponível", failure);
        }
    }

    static JSONArray unplayableIds(Context context) {
        try {
            return new JSONArray(instance(context).callAttr("unplayable_ids_json").toString());
        } catch (Exception failure) {
            return new JSONArray();
        }
    }

    static JSONArray prefetch(Context context, List<String> ids) {
        try {
            return new JSONArray(instance(context).callAttr("prefetch_ids_json", new JSONArray(ids).toString()).toString());
        } catch (Exception failure) {
            return new JSONArray();
        }
    }

    static JSONArray completedDownloads(Context context) throws Exception {
        return new JSONArray(instance(context).callAttr("completed_downloads_json").toString());
    }

    static void retireDownload(Context context, String id, long at) {
        instance(context).callAttr("retire_download", id, at);
    }
}
