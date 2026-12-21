package app.stormusic;

import android.content.Context;
import com.chaquo.python.PyObject;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

final class LocalEngine {
    private static final Executor REQUESTS = executor(2);
    private static final Executor SEARCH = executor(2);
    private static final Executor RELATED = executor(1);

    private static Executor executor(int threads) {
        return new ThreadPoolExecutor(threads, threads, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(16));
    }

    static Executor executorFor(String path) {
        if (path.startsWith("/api/v1/audio/search?")) return SEARCH;
        if (path.startsWith("/api/v1/audio/related?")) return RELATED;
        return REQUESTS;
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
            response.getJSONObject("body").put("app_version", BuildConfig.VERSION_NAME);
        }
        return response;
    }

    static JSONObject resolve(Context context, String id, boolean refresh, boolean localOnly) throws IOException {
        try {
            return new JSONObject(instance(context).callAttr("resolve_json", id, refresh, localOnly).toString());
        } catch (Exception failure) {
            throw new IOException("Faixa indisponível no motor Android", failure);
        }
    }

    static JSONArray completedDownloads(Context context) throws Exception {
        return new JSONArray(instance(context).callAttr("completed_downloads_json").toString());
    }

    static void retireDownload(Context context, String id, long at) {
        instance(context).callAttr("retire_download", id, at);
    }
}
