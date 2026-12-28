package app.stormusic;

import android.app.PendingIntent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import java.io.File;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.session.MediaSession;
import androidx.media3.session.CommandButton;
import androidx.media3.session.LibraryResult;
import androidx.media3.session.MediaLibraryService;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionError;
import androidx.media3.session.SessionResult;
import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/** A foreground media service continues transitions without JavaScript or a visible Activity. */
@androidx.annotation.OptIn(markerClass = androidx.media3.common.util.UnstableApi.class)
public final class PlaybackService extends MediaLibraryService {
    public static final String COMMAND = "app.stormusic.command";
    private static final String LIKE = "app.stormusic.like";
    private static final String DISLIKE = "app.stormusic.dislike";
    private static final String ROOT = "stormusic:root";
    private static final String RECENT = "stormusic:recent";
    private static final String QUEUE = "stormusic:queue";
    private static final String DOWNLOADS = "stormusic:downloads";
    private static final String RESUME = "stormusic:resume";
    private static final String DOWNLOAD_PREFIX = "stormusic:offline:";

    private static final int MAX_CONSECUTIVE_FAILURES = 6;
    private static final int STALL_TIMEOUT_TICKS = 6;

    private ExoPlayer player;
    private final Set<String> refreshAudio = ConcurrentHashMap.newKeySet();
    private final Set<String> retriedTracks = new HashSet<>();
    private final Set<String> reportedUnplayable = ConcurrentHashMap.newKeySet();
    private MediaLibrarySession session;
    private SharedPreferences saved;
    private NativeFeedback feedback;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private JSONObject history = new JSONObject();
    private int repeatDays = 1;
    private String error = "";
    private String measuredId = "";
    private long lastPosition;
    private double listened;
    private long startedAt;
    private int ticks;
    private int stalledTicks;
    private int consecutiveFailures;
    private boolean finishedTrack;
    private boolean skippedToEnd;
    private final ExecutorService libraryExecutor = Executors.newSingleThreadExecutor();
    private List<MediaItem> downloads = Collections.emptyList();
    private boolean downloadsLoaded;
    private boolean refreshingDownloads;
    private ConnectivityManager connectivity;
    private volatile boolean offline;
    private boolean recoverOfflinePlayback;
    private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
            updateConnection(!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED));
        }

        @Override public void onLost(Network network) {
            updateConnection(true);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        saved = getSharedPreferences("playback", MODE_PRIVATE);
        feedback = new NativeFeedback(saved.getString("feedback", "{}"));
        try { history = new JSONObject(saved.getString("history", "{}")); } catch (Exception ignored) { }
        repeatDays = saved.getInt("repeatDays", 1);
        var renderers = new MusicRenderers(this);
        var sources = new ResolvingDataSource.Factory(new DefaultDataSource.Factory(this,
            new DefaultHttpDataSource.Factory().setConnectTimeoutMs(6000).setReadTimeoutMs(10000)), data -> {
                String id = data.uri.getLastPathSegment();
                if (!"stormusic".equals(data.uri.getScheme()) || id == null || !id.matches("[A-Za-z0-9_-]{11}"))
                    throw new java.io.IOException("Faixa inválida");
                JSONObject source = LocalEngine.resolve(this, id, refreshAudio.remove(id), offline);
                renderers.rememberLevel(id, source.optDouble("loudnessDb", Double.NaN));
                if (source.has("file")) return data.withUri(Uri.fromFile(new File(source.optString("file"))));
                Map<String, String> headers = new HashMap<>(data.httpRequestHeaders);
                JSONObject upstream = source.optJSONObject("headers");
                if (upstream != null) upstream.keys().forEachRemaining(name -> headers.put(name, upstream.optString(name)));
                return data.buildUpon().setUri(source.optString("url")).setHttpRequestHeaders(headers).build();
            });
        var buffer = new DefaultLoadControl.Builder().setBufferDurationsMs(
            DefaultLoadControl.DEFAULT_MIN_BUFFER_MS, DefaultLoadControl.DEFAULT_MAX_BUFFER_MS,
            500, DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS).build();
        player = new ExoPlayer.Builder(this, renderers).setLoadControl(buffer)
            .setMediaSourceFactory(new DefaultMediaSourceFactory(sources)).build();
        player.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true);
        player.setHandleAudioBecomingNoisy(true);
        player.setWakeMode(C.WAKE_MODE_NETWORK);
        player.setRepeatMode(Player.REPEAT_MODE_OFF);
        player.addListener(new Player.Listener() {
            @Override public void onMediaItemTransition(MediaItem item, int reason) {
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK) finishTrack();
                finishedTrack = false;
                skippedToEnd = false;
                stalledTicks = 0;
                measuredId = item == null ? "" : item.mediaId; listened = 0; startedAt = System.currentTimeMillis(); lastPosition = player.getCurrentPosition();
                error = ""; updateButtons(); persist();
                prefetchUpcoming();
                if (session != null) {
                    if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED) notifyQueueChanged();
                    session.notifyChildrenChanged(RECENT, item == null ? 0 : 1, null);
                }
            }
            @Override public void onTimelineChanged(Timeline timeline, int reason) {
                if (reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED) {
                    persist();
                    if (session != null) notifyQueueChanged();
                }
            }
            @Override public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY) {
                    consecutiveFailures = 0;
                    stalledTicks = 0;
                    error = "";
                    MediaItem current = player.getCurrentMediaItem();
                    if (current != null) retriedTracks.remove(current.mediaId);
                } else if (state == Player.STATE_ENDED) {
                    stalledTicks = 0;
                    finishTrack();
                }
            }
            @Override public void onIsPlayingChanged(boolean isPlaying) {
                if (isPlaying) {
                    consecutiveFailures = 0;
                    stalledTicks = 0;
                    error = "";
                }
            }
            @Override public void onPositionDiscontinuity(Player.PositionInfo oldPosition,
                    Player.PositionInfo newPosition, int reason) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK) {
                    stalledTicks = 0;
                    persist();
                }
            }
            @Override public void onPlayerError(PlaybackException failure) {
                String id = player.getCurrentMediaItem() == null ? null : player.getCurrentMediaItem().mediaId;
                int index = player.getCurrentMediaItemIndex();
                recoverFromTrackFailure(id, index, isPermanentFailure(failure), alreadyExhaustedExtraction(failure));
            }
            @Override public void onPlayWhenReadyChanged(boolean ready, int reason) {
                if (ready) {
                    error = "";
                    stalledTicks = 0;
                } else {
                    recoverOfflinePlayback = false;
                    stalledTicks = 0;
                }
                persist();
            }
        });
        // Keep the saved playlist ready for a future play command, with no audio on service start.
        MediaSession.MediaItemsWithStartPosition restored = restoreQueue();
        if (restored != null) player.setMediaItems(restored.mediaItems, restored.startIndex, restored.startPositionMs);
        session = new MediaLibrarySession.Builder(this, player, new LibraryCallback())
            .setMediaButtonPreferences(feedbackButtons())
            .setSessionActivity(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
            .build();
        connectivity = getSystemService(ConnectivityManager.class);
        offline = !hasInternet();
        if (connectivity != null) {
            try { connectivity.registerDefaultNetworkCallback(networkCallback, handler); }
            catch (Exception ignored) { }
        }
        syncUnplayableFromEngine();
        refreshDownloads();
        handler.post(tick);
    }

    private static boolean isPermanentFailure(Throwable failure) {
        if (failure instanceof PlaybackException playback) {
            int code = playback.errorCode;
            if (code == PlaybackException.ERROR_CODE_DECODING_FAILED
                    || code == PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED
                    || code == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED
                    || code == PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED
                    || code == PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND) {
                return true;
            }
        }
        Throwable cause = failure;
        for (int depth = 0; cause != null && depth < 8; depth++, cause = cause.getCause()) {
            if (cause instanceof LocalEngine.TrackUnavailableException) return true;
            if (cause instanceof HttpDataSource.InvalidResponseCodeException http && http.responseCode == 404) return true;
        }
        return false;
    }

    private static boolean alreadyExhaustedExtraction(Throwable failure) {
        Throwable cause = failure;
        for (int depth = 0; cause != null && depth < 8; depth++, cause = cause.getCause()) {
            if (cause instanceof LocalEngine.ExtractionFailedException) return true;
        }
        return false;
    }

    private void syncUnplayableFromEngine() {
        try {
            libraryExecutor.execute(() -> {
                JSONArray ids = LocalEngine.unplayableIds(this);
                for (int i = 0; i < ids.length(); i++) {
                    String id = ids.optString(i);
                    if (id.matches("[A-Za-z0-9_-]{11}")) reportedUnplayable.add(id);
                }
            });
        } catch (RejectedExecutionException ignored) { }
    }

    private void prefetchUpcoming() {
        if (offline || session == null || player == null) return;
        int current = player.getCurrentMediaItemIndex();
        if (current < 0) return;
        List<String> upcoming = new ArrayList<>(3);
        for (int i = current + 1; i < player.getMediaItemCount() && upcoming.size() < 3; i++) {
            String id = player.getMediaItemAt(i).mediaId;
            if (!reportedUnplayable.contains(id)) upcoming.add(id);
        }
        if (upcoming.isEmpty()) return;
        LocalEngine.prefetchExecutor().execute(() -> {
            JSONArray failed = LocalEngine.prefetch(this, upcoming);
            if (failed.length() == 0) return;
            List<String> badIds = new ArrayList<>(failed.length());
            for (int i = 0; i < failed.length(); i++) {
                String bad = failed.optString(i);
                if (bad.matches("[A-Za-z0-9_-]{11}")) {
                    reportedUnplayable.add(bad);
                    badIds.add(bad);
                }
            }
            if (badIds.isEmpty()) return;
            handler.post(() -> {
                if (session == null || player == null) return;
                int playingIndex = player.getCurrentMediaItemIndex();
                for (int i = player.getMediaItemCount() - 1; i > playingIndex; i--) {
                    if (badIds.contains(player.getMediaItemAt(i).mediaId)) {
                        player.removeMediaItem(i);
                    }
                }
            });
        });
    }

    private void recoverFromTrackFailure(String id, int index, boolean permanent, boolean skipRetry) {
        error = "";
        stalledTicks = 0;
        boolean wantPlay = player.getPlayWhenReady();
        if (offline || !hasInternet()) {
            if (wantPlay) {
                recoverOfflinePlayback = true;
                refreshDownloads();
            } else {
                player.pause();
                persist();
            }
            return;
        }
        if (!permanent && !skipRetry && id != null && !retriedTracks.contains(id)) {
            retriedTracks.add(id);
            refreshAudio.add(id);
            long pos = Math.max(0, player.getCurrentPosition());
            if (index >= 0 && index < player.getMediaItemCount()) player.seekTo(index, pos);
            player.prepare();
            player.setPlayWhenReady(wantPlay);
            persist();
            return;
        }
        consecutiveFailures++;
        if (id != null) {
            retriedTracks.remove(id);
            if (permanent) {
                reportedUnplayable.add(id);
                try { libraryExecutor.execute(() -> LocalEngine.markUnplayable(this, id)); }
                catch (RejectedExecutionException ignored) { }
            }
        }
        int removeAt = (index >= 0 && index < player.getMediaItemCount()
            && id != null && id.equals(player.getMediaItemAt(index).mediaId))
            ? index : (id == null ? -1 : indexOf(playlist(), id));
        if (removeAt >= 0 && removeAt < player.getMediaItemCount()) {
            player.removeMediaItem(removeAt);
        }
        int remaining = player.getMediaItemCount();
        if (wantPlay && consecutiveFailures < MAX_CONSECUTIVE_FAILURES && remaining > 0) {
            int nextIndex = removeAt >= 0 ? removeAt : Math.max(0, player.getCurrentMediaItemIndex());
            if (nextIndex < remaining) {
                player.seekTo(nextIndex, 0);
                player.prepare();
                player.setPlayWhenReady(true);
                prefetchUpcoming();
            } else {
                player.pause();
            }
        } else if (wantPlay && consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && !downloads.isEmpty()) {
            recoverOfflinePlayback = true;
            reconcileOfflineQueue();
        } else {
            player.pause();
        }
        persist();
    }

    private MediaSession.MediaItemsWithStartPosition restoreQueue() {
        try {
            JSONObject restore = new JSONObject(saved.getString("queue", "{}"));
            JSONArray tracks = restore.optJSONArray("tracks");
            if (tracks != null && tracks.length() > 0) {
                String id = restore.optString("trackId");
                List<MediaItem> items = items(tracks, id);
                int at = indexOf(items, id);
                if (!items.isEmpty()) {
                    return new MediaSession.MediaItemsWithStartPosition(items, Math.max(0, at),
                        at >= 0 ? Math.max(0, restore.optLong("position")) : 0);
                }
            }
        } catch (Exception ignored) { }
        return null;
    }

    private final class LibraryCallback implements MediaLibrarySession.Callback {
        @Override public MediaSession.ConnectionResult onConnect(MediaSession mediaSession, MediaSession.ControllerInfo controller) {
            boolean own = isOwnController(controller);
            if (!own && !controller.isTrusted() && !mediaSession.isAutoCompanionController(controller)) {
                return MediaSession.ConnectionResult.reject();
            }

            var commands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon()
                .remove(SessionCommand.COMMAND_CODE_LIBRARY_SEARCH)
                .remove(SessionCommand.COMMAND_CODE_LIBRARY_GET_SEARCH_RESULT)
                .add(new SessionCommand(LIKE, Bundle.EMPTY))
                .add(new SessionCommand(DISLIKE, Bundle.EMPTY));
            if (own) commands.add(new SessionCommand(COMMAND, Bundle.EMPTY));

            var playerCommands = MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
                .remove(Player.COMMAND_SET_REPEAT_MODE)
                .remove(Player.COMMAND_SET_SHUFFLE_MODE);
            if (!own) playerCommands.remove(Player.COMMAND_CHANGE_MEDIA_ITEMS);

            return new MediaSession.ConnectionResult.AcceptedResultBuilder(mediaSession)
                .setAvailableSessionCommands(commands.build())
                .setAvailablePlayerCommands(playerCommands.build()).build();
        }

        @Override public ListenableFuture<LibraryResult<MediaItem>> onGetLibraryRoot(MediaLibrarySession session,
                MediaSession.ControllerInfo controller, LibraryParams params) {
            if ((!offline || downloadsLoaded) && session.isAutoCompanionController(controller)
                    && player.getCurrentMediaItem() != null
                    && !player.getPlayWhenReady() && player.getPlaybackState() == Player.STATE_IDLE
                    && player.getPlayerError() == null) {
                // Media3 exposes a prepared player as paused to the legacy Android Auto browser.
                player.prepare();
            }
            String id = params != null && params.isRecent ? RECENT : ROOT;
            return Futures.immediateFuture(LibraryResult.ofItem(folder(id, "Stormusic"), params));
        }

        @Override public ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> onGetChildren(MediaLibrarySession session,
                MediaSession.ControllerInfo browser, String parentId, int page, int pageSize, LibraryParams params) {
            switch (parentId) {
                case ROOT:
                    return Futures.immediateFuture(LibraryResult.ofItemList(
                        ImmutableList.of(folder(QUEUE, "Fila atual"), folder(DOWNLOADS, "Baixadas")), params));
                case RECENT:
                    MediaItem recent = resumeItem(false);
                    return Futures.immediateFuture(LibraryResult.ofItemList(
                        recent == null ? ImmutableList.of() : ImmutableList.of(recent), params));
                case QUEUE:
                    List<MediaItem> result = new ArrayList<>();
                    MediaItem resume = resumeItem(true);
                    if (resume != null) result.add(resume);
                    for (MediaItem item : playlist()) result.add(browseItem(item, item.mediaId));
                    return Futures.immediateFuture(LibraryResult.ofItemList(result, params));
                case DOWNLOADS:
                    return Futures.transform(downloadItems(), items -> {
                        List<MediaItem> downloads = new ArrayList<>();
                        for (MediaItem item : items) downloads.add(browseItem(item, DOWNLOAD_PREFIX + item.mediaId));
                        return LibraryResult.ofItemList(downloads, params);
                    }, Runnable::run);
                default:
                    return Futures.immediateFuture(LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE));
            }
        }

        @Override public ListenableFuture<LibraryResult<MediaItem>> onGetItem(MediaLibrarySession session,
                MediaSession.ControllerInfo browser, String id) {
            if (id.startsWith(DOWNLOAD_PREFIX)) {
                return Futures.transform(downloadItems(), items -> {
                    int index = indexOf(items, id.substring(DOWNLOAD_PREFIX.length()));
                    return itemResult(index < 0 ? null : browseItem(items.get(index), id));
                }, Runnable::run);
            }
            switch (id) {
                case ROOT: case RECENT: return Futures.immediateFuture(itemResult(folder(id, "Stormusic")));
                case QUEUE: return Futures.immediateFuture(itemResult(folder(id, "Fila atual")));
                case DOWNLOADS: return Futures.immediateFuture(itemResult(folder(id, "Baixadas")));
                case RESUME: return Futures.immediateFuture(itemResult(resumeItem(false)));
                default:
                    List<MediaItem> queue = playlist();
                    int index = indexOf(queue, id);
                    return Futures.immediateFuture(itemResult(index < 0 ? null : browseItem(queue.get(index), id)));
            }
        }

        @Override public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onSetMediaItems(MediaSession session,
                MediaSession.ControllerInfo controller, List<MediaItem> requested, int startIndex, long startPositionMs) {
            if (requested.size() != 1) {
                return Futures.immediateFailedFuture(new IllegalArgumentException("Selecione uma faixa."));
            }
            String id = requested.get(0).mediaId;
            if (id.startsWith(DOWNLOAD_PREFIX)) {
                String selected = id.substring(DOWNLOAD_PREFIX.length());
                return Futures.transform(downloadItems(), items -> {
                    int at = indexOf(items, selected);
                    if (at < 0) throw new IllegalArgumentException("Download indisponível.");
                    List<MediaItem> offline = new ArrayList<>();
                    offline.add(items.get(at));
                    for (int offset = 1; offset < items.size(); offset++) {
                        MediaItem item = items.get((at + offset) % items.size());
                        if (eligibleDownload(item.mediaId)) offline.add(item);
                    }
                    return new MediaSession.MediaItemsWithStartPosition(offline, 0, 0);
                }, handler::post);
            }
            List<MediaItem> queue = playlist();
            int current = player.getCurrentMediaItemIndex();
            int at = RESUME.equals(id) ? current : indexOf(queue, id);
            if (at < 0 || at >= queue.size()) {
                return Futures.immediateFailedFuture(new IllegalArgumentException("Faixa indisponível na fila."));
            }
            return Futures.immediateFuture(new MediaSession.MediaItemsWithStartPosition(
                queue, at, at == current ? player.getCurrentPosition() : 0));
        }

        @Override public ListenableFuture<MediaSession.MediaItemsWithStartPosition> onPlaybackResumption(MediaSession session,
                MediaSession.ControllerInfo controller) {
            MediaSession.MediaItemsWithStartPosition restored = restoreQueue();
            if (restored == null) {
                return Futures.immediateFailedFuture(new IllegalStateException("Nenhuma fila salva."));
            }
            return Futures.immediateFuture(restored);
        }

        @Override public ListenableFuture<SessionResult> onCustomCommand(MediaSession mediaSession,
                MediaSession.ControllerInfo controller, SessionCommand command, Bundle args) {
            boolean own = isOwnController(controller);
            boolean rating = LIKE.equals(command.customAction) || DISLIKE.equals(command.customAction);
            if ((!own && !controller.isTrusted() && !mediaSession.isAutoCompanionController(controller))
                    || (!rating && !(own && COMMAND.equals(command.customAction)))) {
                return Futures.immediateFuture(new SessionResult(SessionError.ERROR_PERMISSION_DENIED));
            }
            Bundle output = new Bundle();
            try {
                JSONObject input;
                if (rating) input = new JSONObject().put("type", "feedback").put("kind", LIKE.equals(command.customAction) ? "like" : "dislike");
                else input = new JSONObject(args.getString("json", "{}"));
                execute(input);
                if (own) output.putString("json", snapshot().toString());
            } catch (Exception failure) {
                if (!own) return Futures.immediateFuture(new SessionResult(SessionError.ERROR_UNKNOWN));
                try { JSONObject state = snapshot(); state.put("commandError", failure.getMessage()); output.putString("json", state.toString()); }
                catch (Exception ignored) { output.putString("json", "{\"commandError\":\"Comando inválido\"}"); }
            }
            return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS, output));
        }
    }

    private boolean isOwnController(MediaSession.ControllerInfo controller) {
        return controller.getUid() == Process.myUid() && getPackageName().equals(controller.getPackageName());
    }

    private List<MediaItem> playlist() {
        List<MediaItem> items = new ArrayList<>();
        for (int i = 0; i < player.getMediaItemCount(); i++) items.add(player.getMediaItemAt(i));
        return items;
    }

    private static MediaItem folder(String id, String title) {
        return new MediaItem.Builder().setMediaId(id)
            .setMediaMetadata(new MediaMetadata.Builder().setTitle(title)
                .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
                .setIsBrowsable(true).setIsPlayable(false).build()).build();
    }

    private static MediaItem browseItem(MediaItem item, String id) {
        return new MediaItem.Builder().setMediaId(id)
            .setMediaMetadata(item.mediaMetadata.buildUpon().setExtras(null).build()).build();
    }

    private MediaItem resumeItem(boolean forMenu) {
        MediaItem current = player.getCurrentMediaItem();
        if (current == null) return null;
        MediaItem item = browseItem(current, RESUME);
        if (!forMenu) return item;
        return item.buildUpon().setMediaMetadata(item.mediaMetadata.buildUpon()
            .setTitle("Continuar ouvindo").setArtist(current.mediaMetadata.title).build()).build();
    }

    private void notifyQueueChanged() {
        int count = player.getMediaItemCount();
        session.notifyChildrenChanged(QUEUE, count == 0 ? 0 : count + 1, null);
    }

    private static LibraryResult<MediaItem> itemResult(MediaItem item) {
        return item == null ? LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE)
            : LibraryResult.ofItem(item, null);
    }

    private boolean hasInternet() {
        if (connectivity == null) return true;
        Network network = connectivity.getActiveNetwork();
        NetworkCapabilities capabilities = network == null ? null : connectivity.getNetworkCapabilities(network);
        return capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
    }

    private void updateConnection(boolean disconnected) {
        if (session == null || offline == disconnected) return;
        offline = disconnected;
        if (offline) refreshDownloads();
        else recoverOfflinePlayback = false;
    }

    private boolean eligibleDownload(String id) {
        return !recentlyHeard(id) && !"dislike".equals(feedback.kind(id));
    }

    private void refreshDownloads() {
        if (refreshingDownloads) return;
        refreshingDownloads = true;
        ListenableFuture<List<MediaItem>> result = downloadItems();
        result.addListener(() -> {
            refreshingDownloads = false;
            if (session == null) return;
            try {
                List<MediaItem> updated = Futures.getDone(result);
                boolean changed = !downloads.equals(updated);
                downloads = updated;
                downloadsLoaded = true;
                if (offline) reconcileOfflineQueue();
                if (changed) session.notifyChildrenChanged(DOWNLOADS, downloads.size(), null);
            } catch (ExecutionException failure) {
                android.util.Log.w("Stormusic", "Falha ao atualizar as faixas baixadas", failure);
            }
        }, handler::post);
    }

    private void reconcileOfflineQueue() {
        Map<String, MediaItem> local = new LinkedHashMap<>();
        for (MediaItem item : downloads) local.put(item.mediaId, item);
        MediaItem current = player.getCurrentMediaItem();
        boolean failed = player.getPlayerError() != null;
        boolean resume = recoverOfflinePlayback && player.getPlayWhenReady();
        recoverOfflinePlayback = false;
        List<MediaItem> queue = playlist();
        int start = current == null ? 0 : player.getCurrentMediaItemIndex() + 1;
        boolean keepCurrent = current != null && !failed && (local.containsKey(current.mediaId)
            || (player.getPlayWhenReady() && player.getPlaybackState() != Player.STATE_ENDED));
        Set<String> previous = new HashSet<>();
        if (current != null) {
            previous.add(current.mediaId);
            if (keepCurrent) {
                for (MediaItem item : queue.subList(0, start - 1)) {
                    if (local.containsKey(item.mediaId)) previous.add(item.mediaId);
                }
            }
        }
        List<String> queued = new ArrayList<>();
        for (MediaItem item : queue.subList(start, queue.size())) queued.add(item.mediaId);
        List<MediaItem> upcoming = new ArrayList<>();
        for (String id : OfflineQueue.upcoming(queued, local.keySet(), previous, this::eligibleDownload)) {
            upcoming.add(local.get(id));
        }
        if (!keepCurrent && !upcoming.isEmpty()) {
            boolean play = resume || (player.getPlayWhenReady() && !failed);
            player.setMediaItems(upcoming);
            player.prepare();
            player.setPlayWhenReady(play);
        } else if (current != null && !keepCurrent && player.getPlaybackState() == Player.STATE_ENDED) {
            player.pause();
            player.clearMediaItems();
        } else if (current != null) {
            if (!sameIds(queue.subList(start, queue.size()), upcoming))
                player.replaceMediaItems(start, queue.size(), upcoming);
            for (int i = start - 2; i >= 0; i--)
                if (!local.containsKey(queue.get(i).mediaId)) player.removeMediaItem(i);
            if (keepCurrent && local.containsKey(current.mediaId) && player.getPlaybackState() == Player.STATE_IDLE) {
                player.prepare();
            }
            if (failed && player.getPlayWhenReady()) {
                player.pause();
            }
        }
    }

    private static boolean sameIds(List<MediaItem> first, List<MediaItem> second) {
        if (first.size() != second.size()) return false;
        for (int i = 0; i < first.size(); i++)
            if (!first.get(i).mediaId.equals(second.get(i).mediaId)) return false;
        return true;
    }

    private void finishTrack() {
        if (finishedTrack || skippedToEnd || listened < 1 || measuredId.isEmpty()) return;
        finishedTrack = true;
        String id = measuredId;
        long at = System.currentTimeMillis();
        // The same executor serializes retirement with reads for the car's library.
        libraryExecutor.execute(() -> {
            try { LocalEngine.retireDownload(this, id, at); }
            catch (Exception failure) { android.util.Log.w("Stormusic", "Falha ao renovar o download", failure); }
            handler.post(() -> { if (session != null) refreshDownloads(); });
        });
    }

    private ListenableFuture<List<MediaItem>> downloadItems() {
        try {
            return Futures.submit(() -> {
                JSONArray downloads = LocalEngine.completedDownloads(this);
                List<MediaItem> items = new ArrayList<>();
                for (int i = 0; i < downloads.length(); i++) {
                    JSONObject download = downloads.getJSONObject(i);
                    String id = download.getString("id");
                    if (!id.matches("[A-Za-z0-9_-]{11}")) continue;
                    String artist = download.optString("artist");
                    String album = download.optString("album");
                    JSONObject track = new JSONObject().put("id", "yt:" + id).put("ytId", id)
                        .put("title", download.optString("title", id))
                        .put("artist", artist.isEmpty() ? "Artista" : artist)
                        .put("genre", "yt").put("sub", album)
                        .put("moods", new JSONArray()).put("energy", 0.5)
                        .put("dur", download.optDouble("duration", 0));
                    items.add(playableTrack(track, id));
                }
                return items;
            }, libraryExecutor);
        } catch (RejectedExecutionException busy) {
            return Futures.immediateFailedFuture(busy);
        }
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            try {
                long position = player.getCurrentPosition();
                if (player.isPlaying() && !measuredId.isEmpty()) {
                    stalledTicks = 0;
                    long delta = position - lastPosition;
                    if (delta > 0 && delta < 2500) listened += delta / 1000.0;
                    if (listened >= 1) {
                        JSONObject event = history.optJSONObject(measuredId);
                        if (event == null) event = new JSONObject();
                        event.put("at", System.currentTimeMillis()); event.put("seconds", listened); event.put("startedAt", startedAt);
                        MediaItem current = player.getCurrentMediaItem();
                        if (current != null) event.put("track", track(current));
                        history.put(measuredId, event);
                    }
                } else if (player.getPlayWhenReady() && player.getPlaybackState() == Player.STATE_BUFFERING) {
                    if (Math.abs(position - lastPosition) < 200) {
                        if (++stalledTicks >= STALL_TIMEOUT_TICKS) {
                            String id = player.getCurrentMediaItem() == null ? null : player.getCurrentMediaItem().mediaId;
                            recoverFromTrackFailure(id, player.getCurrentMediaItemIndex(), false, false);
                        }
                    } else {
                        stalledTicks = 0;
                    }
                } else {
                    stalledTicks = 0;
                }
                lastPosition = position;
                ++ticks;
                if (ticks % 5 == 0) persist();
                if (ticks % 15 == 0) refreshDownloads();
            } catch (Exception ignored) { }
            handler.postDelayed(this, 1000);
        }
    };

    private JSONObject track(MediaItem item) throws Exception {
        return new JSONObject(item.mediaMetadata.extras.getString("track", "{}"));
    }
    private List<CommandButton> feedbackButtons() {
        String id = player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId;
        boolean liked = "like".equals(feedback.kind(id)), disliked = "dislike".equals(feedback.kind(id));
        return java.util.Arrays.asList(
            new CommandButton.Builder(liked ? CommandButton.ICON_THUMB_UP_FILLED : CommandButton.ICON_THUMB_UP_UNFILLED)
                .setDisplayName(liked ? "Remover curtida" : "Gostei").setSessionCommand(new SessionCommand(LIKE, Bundle.EMPTY)).build(),
            new CommandButton.Builder(disliked ? CommandButton.ICON_THUMB_DOWN_FILLED : CommandButton.ICON_THUMB_DOWN_UNFILLED)
                .setDisplayName("Não gostei").setSessionCommand(new SessionCommand(DISLIKE, Bundle.EMPTY)).build());
    }
    private void updateButtons() { if (session != null) session.setMediaButtonPreferences(feedbackButtons()); }
    private void next() {
        if (player.hasNextMediaItem()) player.seekToNextMediaItem();
        else {
            skippedToEnd = true;
            player.pause();
            player.seekTo(player.getDuration() > 0 ? player.getDuration() : 0);
        }
    }
    private void rate(JSONObject input) throws Exception {
        MediaItem current = player.getCurrentMediaItem();
        if (current == null) return;
        // A delayed in-app tap cannot rate a different track after an autonomous transition.
        if (input.has("id") && !current.mediaId.equals(input.getString("id"))) return;
        String kind = feedback.react(track(current), input.getString("kind"));
        if ("dislike".equals(kind)) {
            String artist = String.valueOf(current.mediaMetadata.artist);
            for (int i = player.getMediaItemCount() - 1; i > player.getCurrentMediaItemIndex(); i--)
                if (artist.equals(String.valueOf(player.getMediaItemAt(i).mediaMetadata.artist))) player.removeMediaItem(i);
            next();
        }
        updateButtons();
    }
    private int indexOf(List<MediaItem> items, String id) {
        for (int i = 0; i < items.size(); i++) if (items.get(i).mediaId.equals(id)) return i;
        return -1;
    }
    private static String normalizeSongKey(String title, String artist) {
        if (title == null || title.isEmpty()) return "";
        String t = java.text.Normalizer.normalize(title, java.text.Normalizer.Form.NFD)
            .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
            .toLowerCase(java.util.Locale.ROOT)
            .replaceAll("\\(.*?\\)|\\[.*?\\]|\\{.*?\\}", " ")
            .replaceAll("\\s[-–—|:]\\s.*$", " ")
            .replaceAll("\\b(remaster(ed)?|\\d{4}\\s+remaster|official|oficial|audio|video|lyrics?|edit|version)\\b", " ")
            .replaceAll("[^a-z0-9]+", " ").trim();
        if (t.isEmpty()) return "";
        String a = artist == null ? "" : java.text.Normalizer.normalize(artist, java.text.Normalizer.Form.NFD)
            .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
            .toLowerCase(java.util.Locale.ROOT)
            .split(",|&| feat\\.?| ft\\.?")[0]
            .replaceAll("[^a-z0-9]+", " ").trim();
        if (a.isEmpty() || "desconhecido".equals(a) || "artista".equals(a) || "unknown".equals(a)) return "::" + t;
        return a + "::" + t;
    }
    private boolean recentlyHeard(String id) {
        return recentlyHeard(id, null, null);
    }
    private boolean recentlyHeard(String id, String title, String artist) {
        if (repeatDays <= 0) return false;
        long cutoff = System.currentTimeMillis() - repeatDays * 86400000L;
        JSONObject direct = history.optJSONObject(id);
        if (direct != null && direct.optLong("at") > cutoff) return true;
        String targetKey = normalizeSongKey(title, artist);
        if (targetKey.isEmpty()) return false;
        String targetTitleOnly = targetKey.contains("::") ? targetKey.substring(targetKey.indexOf("::") + 2) : "";
        Iterator<String> keys = history.keys();
        while (keys.hasNext()) {
            JSONObject ev = history.optJSONObject(keys.next());
            if (ev == null || ev.optLong("at") <= cutoff) continue;
            JSONObject tr = ev.optJSONObject("track");
            if (tr == null) continue;
            String histKey = normalizeSongKey(tr.optString("title"), tr.optString("artist"));
            if (histKey.isEmpty()) continue;
            if (histKey.equals(targetKey)) return true;
            if ((histKey.startsWith("::") || targetKey.startsWith("::")) && !targetTitleOnly.isEmpty()
                    && histKey.endsWith("::" + targetTitleOnly)) return true;
        }
        return false;
    }
    private List<MediaItem> items(JSONArray tracks, String currentId) throws Exception {
        return items(tracks, currentId, false);
    }
    private List<MediaItem> items(JSONArray tracks, String currentId, boolean ignoreRepeat) throws Exception {
        if (tracks.length() > 200) throw new IllegalArgumentException("Fila acima de 200 faixas.");
        List<MediaItem> items = new ArrayList<>(); Set<String> ids = new HashSet<>(); Set<String> songs = new HashSet<>();
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject track = tracks.getJSONObject(i);
            String id = track.getString("ytId");
            String title = track.optString("title");
            String artist = track.optString("artist");
            if (!id.matches("[A-Za-z0-9_-]{11}")) throw new IllegalArgumentException("ID de faixa inválido.");
            if (reportedUnplayable.contains(id)) continue;
            if (!ids.add(id)) continue;
            if (!ignoreRepeat && !id.equals(currentId) && (recentlyHeard(id, title, artist) || "dislike".equals(feedback.kind(id)))) continue;
            String songKey = normalizeSongKey(title, artist);
            if (!ignoreRepeat && !id.equals(currentId) && !songKey.isEmpty() && !songs.add(songKey)) continue;
            items.add(playableTrack(track, id));
        }
        return items;
    }
    private static MediaItem playableTrack(JSONObject track, String id) {
        Bundle extras = new Bundle();
        extras.putString("track", track.toString());
        return new MediaItem.Builder().setMediaId(id)
            .setUri("stormusic:///" + id)
            .setMediaMetadata(new MediaMetadata.Builder().setTitle(track.optString("title"))
                .setArtist(track.optString("artist"))
                .setArtworkUri(Uri.parse("https://i.ytimg.com/vi/" + id + "/hqdefault.jpg"))
                .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC).setIsPlayable(true).setIsBrowsable(false)
                .setExtras(extras).build()).build();
    }
    private void execute(JSONObject input) throws Exception {
        switch (input.getString("type")) {
            case "snapshot": return;
            case "feedback": rate(input); break;
            case "feedbackSync": feedback.sync(input.getJSONArray("votes"), input.getLong("revision")); updateButtons(); break;
            case "queue": {
                String currentId = player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId;
                String selected = input.getString("selected");
                boolean preserve = input.optBoolean("preserve");
                boolean ignoreRepeat = input.optBoolean("ignoreRepeat");
                // A response delayed by a suspended web view must not rewind an autonomous transition.
                if (preserve && !currentId.equals(input.optString("expected"))) return;
                repeatDays = Math.max(0, Math.min(10, input.optInt("repeatDays", repeatDays)));
                if (!ignoreRepeat && !selected.equals(currentId) && recentlyHeard(selected)) throw new IllegalArgumentException("Faixa dentro do intervalo sem repetição.");
                List<MediaItem> incoming = items(input.getJSONArray("tracks"), currentId, ignoreRepeat);
                int at = indexOf(incoming, selected);
                if (at < 0 && !preserve && !incoming.isEmpty()) {
                    at = 0;
                    selected = incoming.get(0).mediaId;
                }
                if (at < 0) throw new IllegalArgumentException("Faixa indisponível nesta fila.");
                if (preserve && selected.equals(currentId)) {
                    // Keep the decoder and position; replace only future songs.
                    int currentIndex = player.getCurrentMediaItemIndex();
                    player.replaceMediaItems(currentIndex + 1, player.getMediaItemCount(), incoming.subList(at + 1, incoming.size()));
                } else {
                    consecutiveFailures = 0;
                    stalledTicks = 0;
                    retriedTracks.clear();
                    long position = selected.equals(currentId) ? player.getCurrentPosition() : 0;
                    player.setMediaItems(incoming, at, position); player.prepare();
                    player.setPlayWhenReady(input.optBoolean("play", true));
                }
                if (offline && downloadsLoaded) reconcileOfflineQueue();
                prefetchUpcoming();
                error = ""; break;
            }
            case "play":
                error = "";
                consecutiveFailures = 0;
                stalledTicks = 0;
                if (player.getPlaybackState() == Player.STATE_ENDED) player.seekTo(0);
                if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
                player.play();
                break;
            case "pause": player.pause(); break;
            case "seek": {
                double seconds = input.getDouble("position");
                if (!Double.isFinite(seconds) || seconds < 0) throw new IllegalArgumentException("Posição inválida.");
                long duration = player.getDuration();
                player.seekTo(Math.min((long)(seconds * 1000), duration > 0 ? duration : Long.MAX_VALUE)); break;
            }
            case "next": next(); break;
            case "previous": if (player.hasPreviousMediaItem()) player.seekToPreviousMediaItem(); else player.seekTo(0); break;
            default: throw new IllegalArgumentException("Comando desconhecido.");
        }
        persist();
    }
    private JSONObject snapshot() throws Exception {
        JSONObject out = new JSONObject(); JSONArray tracks = new JSONArray();
        for (int i = 0; i < player.getMediaItemCount(); i++) tracks.put(track(player.getMediaItemAt(i)));
        String status = (player.getPlayerError() != null && !error.isEmpty()) ? "error" : player.isPlaying() ? "playing" :
            player.getPlaybackState() == Player.STATE_BUFFERING ? "buffering" : "paused";
        out.put("status", status); out.put("wantPlay", player.getPlayWhenReady());
        out.put("trackId", player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId);
        out.put("position", player.getCurrentPosition() / 1000.0);
        out.put("duration", Math.max(0, player.getDuration()) / 1000.0);
        out.put("tracks", tracks); out.put("index", player.getCurrentMediaItemIndex());
        out.put("ended", player.getPlaybackState() == Player.STATE_ENDED);
        out.put("history", history); out.put("error", error); out.put("feedback", feedback.snapshot());
        out.put("unplayableIds", new JSONArray(reportedUnplayable));
        return out;
    }
    private void persist() {
        if (player == null) return;
        try {
            long oldest = System.currentTimeMillis() - 11 * 86400000L;
            Iterator<String> keys = history.keys();
            while (keys.hasNext()) if (history.optJSONObject(keys.next()).optLong("at") < oldest) keys.remove();
            JSONObject state = snapshot(); state.put("position", player.getCurrentPosition());
            saved.edit().putString("queue", state.toString()).putString("history", history.toString())
                .putString("feedback", feedback.snapshot().toString()).putInt("repeatDays", repeatDays).apply();
        } catch (Exception ignored) { }
    }
    @Override public MediaLibrarySession onGetSession(MediaSession.ControllerInfo controller) { return session; }
    @Override public void onDestroy() {
        handler.removeCallbacks(tick); persist();
        if (connectivity != null) {
            try { connectivity.unregisterNetworkCallback(networkCallback); }
            catch (Exception ignored) { }
        }
        libraryExecutor.shutdown();
        if (session != null) {
            session.release();
            session = null;
        }
        if (player != null) player.release();
        super.onDestroy();
    }
}
