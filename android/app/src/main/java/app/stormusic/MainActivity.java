package app.stormusic;

import android.app.Activity;
import androidx.core.content.ContextCompat;
import android.app.AlertDialog;
import android.webkit.WebChromeClient;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionToken;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewFeature;
import com.google.common.util.concurrent.ListenableFuture;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.util.ArrayDeque;
import java.util.Collections;

/** The web view controls playback; the service owns its lifetime and queue. */
public final class MainActivity extends Activity {
    static final String ORIGIN = "https://" + WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String ACTION_PLAY = "app.stormusic.PLAY";
    private static final int FILE_CHOOSER_REQUEST = 4102;
    private WebView web;
    private MediaController controller;
    private ListenableFuture<MediaController> future;
    private static final class PendingCommand {
        final String data;
        final JavaScriptReplyProxy reply;
        PendingCommand(String data, JavaScriptReplyProxy reply) { this.data = data; this.reply = reply; }
    }
    private final ArrayDeque<PendingCommand> pending = new ArrayDeque<>();
    private ValueCallback<Uri[]> fileChooserCallback;
    private boolean destroyed;
    private int playShortcutId;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved == null) recordShortcut(getIntent());
        web = new WebView(this);
        web.setBackgroundColor(0xff101018);
        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(0xff030303);
        content.addView(web);
        int safeAreas = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
        int topGap = Math.round(4 * getResources().getDisplayMetrics().density);
        ViewCompat.setOnApplyWindowInsetsListener(content, (view, windowInsets) -> {
            Insets safe = windowInsets.getInsets(safeAreas);
            view.setPadding(safe.left, safe.top + topGap, safe.right, safe.bottom);
            return new WindowInsetsCompat.Builder(windowInsets).setInsets(safeAreas, Insets.NONE).build();
        });
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(true);
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            showError("Atualize o Android System WebView para usar o player Android."); return;
        }
        WebViewCompat.addWebMessageListener(web, "StormusicNative", Collections.singleton(ORIGIN),
            (view, message, origin, mainFrame, reply) -> {
                if (!mainFrame || !ORIGIN.equals(origin.toString())) return;
                String data = message.getData();
                if (data == null || data.length() > 200000) return;
                if (controller == null) { if (pending.size() < 20) pending.add(new PendingCommand(data, reply)); }
                else dispatch(data, reply);
            });
        WebViewCompat.addWebMessageListener(web, "StormusicEngine", Collections.singleton(ORIGIN),
            (view, message, origin, mainFrame, reply) -> {
                String data = message.getData();
                if (!mainFrame || !ORIGIN.equals(origin.toString()) || data == null || data.length() > 524288) return;
                try {
                    JSONObject request = new JSONObject(data);
                    long id = request.getLong("requestId");
                    String path = request.getString("path");
                    if (!(path.equals("/health") || path.startsWith("/api/")) || path.length() > 4096) {
                        reply.postMessage(engineError(id, 400, "Endereço inválido."));
                        return;
                    }
                    if (path.startsWith("/api/v1/updates/")) {
                        handleUpdateRequest(id, path, request.optString("method", "GET"), request.optString("body", ""), reply);
                        return;
                    }
                    try {
                        LocalEngine.executorFor(path).execute(() -> {
                            String response;
                            try {
                                response = LocalEngine.request(getApplicationContext(), path, request.optString("method", "GET"),
                                    request.optString("body", "")).put("requestId", id).toString();
                            } catch (Exception failure) {
                                response = engineError(id, 503, "O motor Android não iniciou. Feche e reabra o aplicativo.");
                            }
                            String result = response;
                            runOnUiThread(() -> { if (!destroyed) reply.postMessage(result); });
                        });
                    } catch (java.util.concurrent.RejectedExecutionException crowded) {
                        reply.postMessage(engineError(id, 429, "O motor Android está ocupado. Tente novamente."));
                    }
                } catch (org.json.JSONException malformed) { return; }
            });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setTitle("Stormusic").setMessage(message)
                    .setPositiveButton("Continuar", (dialog, which) -> result.confirm())
                    .setNegativeButton("Cancelar", (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel()).show();
                return true;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {
                    "application/zip", "application/x-zip-compressed", "application/json", "text/plain", "application/octet-stream"
                });
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try {
                    startActivityForResult(Intent.createChooser(intent, "Selecionar dados do Spotify"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception failure) {
                    fileChooserCallback = null;
                    return false;
                }
            }
        });
        WebViewAssetLoader.PathHandler site = new WebViewAssetLoader.AssetsPathHandler(this);
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
            .addPathHandler("/", path -> {
                WebResourceResponse response = site.handle("site/" + (path.isEmpty() ? "index.html" : path));
                if (response != null && response.getData() != null) return response;
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
                    new ByteArrayInputStream(new byte[0]));
            }).build();
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (ORIGIN.equals(uri.getScheme() + "://" + uri.getAuthority())) return false;
                if (request.isForMainFrame() && "https".equals(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) { }
                }
                return true;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showError("Não foi possível carregar a interface do Stormusic. Tente reabrir o aplicativo.");
            }
        });
        future = new MediaController.Builder(this, new SessionToken(this, new ComponentName(this, PlaybackService.class))).buildAsync();
        future.addListener(() -> {
            if (destroyed) return;
            try {
                controller = future.get();
                while (!pending.isEmpty()) {
                    PendingCommand next = pending.remove();
                    dispatch(next.data, next.reply);
                }
            }
            catch (Exception error) { showError("Não foi possível conectar ao serviço de áudio. Feche e abra o app novamente."); }
        }, ContextCompat.getMainExecutor(this));
        setContentView(content);
        web.loadUrl(ORIGIN + "/index.html");
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        recordShortcut(intent);
    }

    private void recordShortcut(Intent intent) {
        if (ACTION_PLAY.equals(intent.getAction())) playShortcutId++;
    }

    private static String engineError(long id, int status, String message) {
        return "{\"requestId\":" + id + ",\"status\":" + status
            + ",\"body\":{\"error\":{\"message\":" + JSONObject.quote(message) + "}}}";
    }

    private void handleUpdateRequest(long id, String path, String method, String body, androidx.webkit.JavaScriptReplyProxy reply) {
        new Thread(() -> {
            String response;
            try {
                JSONObject out = new JSONObject().put("requestId", id);
                if (path.startsWith("/api/v1/updates/check") && "GET".equals(method)) {
                    String channel = Uri.parse("https://local" + path).getQueryParameter("channel");
                    out.put("status", 200).put("body", AppUpdater.check(channel));
                } else if (path.equals("/api/v1/updates/status") && "GET".equals(method)) {
                    out.put("status", 200).put("body", AppUpdater.status(getApplicationContext()));
                } else if (path.equals("/api/v1/updates/install") && "POST".equals(method)) {
                    JSONObject payload = body.isEmpty() ? new JSONObject() : new JSONObject(body);
                    out.put("status", 202).put("body", AppUpdater.startInstall(getApplicationContext(), payload));
                } else {
                    out.put("status", 404).put("body", new JSONObject().put("error", new JSONObject().put("message", "Operação de atualização indisponível.")));
                }
                response = out.toString();
            } catch (IllegalArgumentException bad) {
                response = engineError(id, 400, bad.getMessage() != null ? bad.getMessage() : "Pedido inválido.");
            } catch (Exception failure) {
                response = engineError(id, 502, "Não foi possível verificar atualizações no GitHub.");
            }
            String result = response;
            runOnUiThread(() -> { if (!destroyed) reply.postMessage(result); });
        }, "stormusic-updater").start();
    }

    private void dispatch(String raw, JavaScriptReplyProxy reply) {
        try {
            Bundle args = new Bundle(); args.putString("json", raw);
            var result = controller.sendCustomCommand(new SessionCommand(PlaybackService.COMMAND, Bundle.EMPTY), args);
            result.addListener(() -> {
                if (destroyed) return;
                try {
                    Bundle extras = result.get().extras;
                    long requestId = extras.getLong("requestId", 0L);
                    String payloadJson = extras.getString("json", "{}");
                    StringBuilder response = new StringBuilder(payloadJson.length() + 64);
                    response.append("{\"requestId\":").append(requestId);
                    if (playShortcutId != 0) response.append(",\"playShortcutId\":").append(playShortcutId);
                    response.append(",\"payload\":").append(payloadJson).append('}');
                    reply.postMessage(response.toString());
                } catch (Exception ignored) { /* The JS request timeout reports disconnection. */ }
            }, ContextCompat.getMainExecutor(this));
        } catch (Exception ignored) { /* Malformed commands never reach the service. */ }
    }

    private void showError(String message) {
        LinearLayout layout = new LinearLayout(this); layout.setOrientation(LinearLayout.VERTICAL); layout.setPadding(32, 64, 32, 32);
        TextView text = new TextView(this); text.setText(message); text.setTextSize(18); layout.addView(text);
        Button retry = new Button(this); retry.setText("Tentar novamente");
        retry.setOnClickListener(v -> recreate()); layout.addView(retry);
        setContentView(layout);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQUEST) return;
        ValueCallback<Uri[]> callback = fileChooserCallback;
        fileChooserCallback = null;
        if (callback == null) return;
        if (resultCode != RESULT_OK || data == null) {
            callback.onReceiveValue(null);
            return;
        }
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            Uri[] uris = new Uri[clip.getItemCount()];
            for (int i = 0; i < clip.getItemCount(); i++) uris[i] = clip.getItemAt(i).getUri();
            callback.onReceiveValue(uris);
        } else if (data.getData() != null) {
            callback.onReceiveValue(new Uri[] { data.getData() });
        } else {
            callback.onReceiveValue(null);
        }
    }

    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
    @Override public void onDestroy() {
        destroyed = true;
        if (fileChooserCallback != null) {
            fileChooserCallback.onReceiveValue(null);
            fileChooserCallback = null;
        }
        if (future != null) MediaController.releaseFuture(future);
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
