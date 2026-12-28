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
    private boolean sessionIgnoreRepeat;
    private boolean prunedForCurrent;
    private JSONObject measuredTrack;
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
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO || reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK) {
                    if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && !measuredId.isEmpty() && measuredTrack != null) {
                        recordHistoryEntry(measuredId, measuredTrack, Math.max(listened, 1.0), startedAt, System.currentTimeMillis());
                    }
                    finishTrack();
                }
                finishedTrack = false;
                skippedToEnd = false;
                stalledTicks = 0;
                prunedForCurrent = false;
                measuredId = item == null ? "" : item.mediaId; listened = 0; startedAt = System.currentTimeMillis(); lastPosition = player.getCurrentPosition();
                try { measuredTrack = item == null ? null : track(item); } catch (Exception ignored) { measuredTrack = null; }
                error = ""; updateButtons();
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && !sessionIgnoreRepeat && repeatDays > 0 && item != null) {
                    String title = item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString();
                    String artist = item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString();
                    if (recentlyHeard(item.mediaId, title, artist)) {
                        int curIdx = player.getCurrentMediaItemIndex();
                        if (curIdx >= 0 && curIdx < player.getMediaItemCount()
                                && item.mediaId.equals(player.getMediaItemAt(curIdx).mediaId)) {
                            player.removeMediaItem(curIdx);
                            if (player.getMediaItemCount() > 0 && curIdx < player.getMediaItemCount()) {
                                player.seekTo(curIdx, 0);
                            } else {
                                player.pause();
                            }
                            persist();
                            return;
                        }
                    }
                }
                pruneUpcomingDuplicates();
                persist();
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
                    sessionIgnoreRepeat = false;
                    List<MediaItem> offline = new ArrayList<>();
                    List<String> seenKeys = new ArrayList<>();
                    MediaItem first = items.get(at);
                    offline.add(first);
                    String firstKey = mediaSongKey(first);
                    if (!firstKey.isEmpty()) seenKeys.add(firstKey);
                    for (int offset = 1; offset < items.size(); offset++) {
                        MediaItem item = items.get((at + offset) % items.size());
                        if (!eligibleDownload(item)) continue;
                        String key = mediaSongKey(item);
                        if (!key.isEmpty() && matchesAnySongKey(seenKeys, key)) continue;
                        if (!key.isEmpty()) seenKeys.add(key);
                        offline.add(item);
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

    private boolean eligibleDownload(MediaItem item) {
        if (item == null) return false;
        String title = item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString();
        String artist = item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString();
        return !recentlyHeard(item.mediaId, title, artist) && !"dislike".equals(feedback.kind(item.mediaId));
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
        List<String> seenKeys = new ArrayList<>();
        if (current != null && keepCurrent) {
            String curKey = mediaSongKey(current);
            if (!curKey.isEmpty()) seenKeys.add(curKey);
        }
        for (String id : OfflineQueue.upcoming(queued, local.keySet(), previous, itemId -> eligibleDownload(local.get(itemId)))) {
            MediaItem candidate = local.get(id);
            String key = mediaSongKey(candidate);
            if (!key.isEmpty() && matchesAnySongKey(seenKeys, key)) continue;
            if (!key.isEmpty()) seenKeys.add(key);
            upcoming.add(candidate);
        }
        sessionIgnoreRepeat = false;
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
                        MediaItem current = player.getCurrentMediaItem();
                        JSONObject currentTrack = current != null ? track(current) : measuredTrack;
                        recordHistoryEntry(measuredId, currentTrack, listened, startedAt, System.currentTimeMillis());
                        if (!prunedForCurrent) {
                            prunedForCurrent = true;
                            pruneUpcomingDuplicates();
                        }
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
    private static final java.util.regex.Pattern ARTIST_SEP_RE = java.util.regex.Pattern.compile("^(.{2,60}?)\\s+[-–—|:]\\s+(.{2,})$");
    private static final java.util.regex.Pattern TRAILING_SEP_RE = java.util.regex.Pattern.compile("\\s[-–—|:]\\s(.+)$");
    private static final java.util.regex.Pattern TRAILING_NOISE_RE = java.util.regex.Pattern.compile(
        "\\b(remaster(ed)?|(?:19|20)\\d{2}|official|oficial|audio|video|clipe|visualizer|lyrics?|letra|legendado|"
        + "edit|radio|extended|version|versao|remix|mix|acoustic|acustico|live|ao vivo|single|explicit|clean|"
        + "deluxe|bonus|mono|stereo|demo|sped up|slowed|reverb|nightcore|8d|hd|4k|feat|ft|from|original|soundtrack|theme)\\b");
    private static final java.util.regex.Pattern NOISE_WORDS_RE = java.util.regex.Pattern.compile(
        "\\b(feat|ft|featuring|with|remaster(ed)?|\\d{4}\\s+remaster|live|ao vivo|acoustic|acustico|remix|mix|"
        + "edit|radio edit|extended|version|versao|cover|karaoke|instrumental|lyrics?|letra|legendado|official|"
        + "oficial|video|clipe|audio|visualizer|hd|4k|sped up|slowed|reverb|nightcore|8d|mono|stereo|demo|deluxe|"
        + "bonus track|single|explicit|clean)\\b");

    private static String compactArtist(String artist) {
        if (artist == null || artist.isEmpty()) return "";
        String a = java.text.Normalizer.normalize(artist, java.text.Normalizer.Form.NFD)
            .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
            .toLowerCase(java.util.Locale.ROOT)
            .replaceAll("\\s*(?:-?\\s*topic|vevo|official(?:\\s+channel)?|oficial)\\s*$", "")
            .replaceAll("^official\\s+", "")
            .split(",|&|\\s+x\\s+|\\s+e\\s+|\\s+feat\\.?|\\s+ft\\.?")[0]
            .replaceAll("[^a-z0-9]+", "").trim();
        if (a.isEmpty() || "desconhecido".equals(a) || "artista".equals(a) || "unknown".equals(a)
                || "variousartists".equals(a) || "topic".equals(a) || "music".equals(a)) return "";
        return a;
    }

    static boolean sameCompactArtist(String a, String b) {
        if (a.isEmpty() || b.isEmpty()) return true;
        if (a.equals(b)) return true;
        return Math.min(a.length(), b.length()) >= 4 && (a.contains(b) || b.contains(a));
    }

    static String normalizeSongKey(String title, String artist) {
        if (title == null || title.isEmpty()) return "";
        String a = compactArtist(artist);
        String s = java.text.Normalizer.normalize(title, java.text.Normalizer.Form.NFD)
            .replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
            .toLowerCase(java.util.Locale.ROOT)
            .replaceAll("\\(.*?\\)|\\[.*?\\]|\\{.*?\\}", " ").trim();
        java.util.regex.Matcher sep = ARTIST_SEP_RE.matcher(s);
        if (sep.matches()) {
            String left = sep.group(1).trim();
            String right = sep.group(2).trim();
            String leftArtist = compactArtist(left);
            if (!a.isEmpty() && !leftArtist.isEmpty() && sameCompactArtist(leftArtist, a)) {
                s = right;
            } else if (TRAILING_NOISE_RE.matcher(right).find()) {
                s = left;
            }
        }
        java.util.regex.Matcher trailing = TRAILING_SEP_RE.matcher(s);
        if (trailing.find() && TRAILING_NOISE_RE.matcher(trailing.group(1)).find()) {
            s = s.substring(0, trailing.start()).trim();
        }
        String t = s.replaceAll("\\b(feat|ft)\\.?\\s.*$", " ")
            .replaceAll(NOISE_WORDS_RE.pattern(), " ")
            .replaceAll("[^a-z0-9]+", " ").trim();
        if (t.isEmpty()) return "";
        return a + "::" + t;
    }

    static boolean sameSongKeys(String keyA, String keyB) {
        if (keyA == null || keyB == null || keyA.isEmpty() || keyB.isEmpty()) return false;
        if (keyA.equals(keyB)) return true;
        int sepA = keyA.indexOf("::");
        int sepB = keyB.indexOf("::");
        if (sepA < 0 || sepB < 0) return false;
        String artistA = keyA.substring(0, sepA);
        String artistB = keyB.substring(0, sepB);
        if (!sameCompactArtist(artistA, artistB)) return false;
        String titleA = keyA.substring(sepA + 2);
        String titleB = keyB.substring(sepB + 2);
        if (titleA.isEmpty() || titleB.isEmpty()) return false;
        return titleA.equals(titleB) || (Math.min(titleA.length(), titleB.length()) >= 5
            && (titleA.contains(titleB) || titleB.contains(titleA)));
    }

    private static boolean matchesAnySongKey(List<String> keys, String candidate) {
        if (candidate == null || candidate.isEmpty()) return false;
        for (String existing : keys) if (sameSongKeys(existing, candidate)) return true;
        return false;
    }

    private static String mediaSongKey(MediaItem item) {
        if (item == null) return "";
        String title = item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString();
        String artist = item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString();
        return normalizeSongKey(title, artist);
    }

    private void recordHistoryEntry(String id, JSONObject tr, double sec, long started, long at) {
        if (id == null || id.isEmpty()) return;
        try {
            JSONObject event = history.optJSONObject(id);
            if (event == null) event = new JSONObject();
            if (at >= event.optLong("at")) event.put("at", at);
            event.put("seconds", Math.max(sec, event.optDouble("seconds", 0)));
            event.put("startedAt", started > 0 ? started : event.optLong("startedAt", at));
            if (tr != null && tr.length() > 0) event.put("track", tr);
            history.put(id, event);
        } catch (Exception ignored) { }
    }

    private void pruneUpcomingDuplicates() {
        if (player == null || sessionIgnoreRepeat) return;
        int curIdx = player.getCurrentMediaItemIndex();
        if (curIdx < 0) return;
        int count = player.getMediaItemCount();
        if (curIdx + 1 >= count) return;
        Set<String> seenIds = new HashSet<>();
        List<String> seenKeys = new ArrayList<>();
        MediaItem curItem = player.getMediaItemAt(curIdx);
        seenIds.add(curItem.mediaId);
        String curKey = mediaSongKey(curItem);
        if (!curKey.isEmpty()) seenKeys.add(curKey);
        List<Integer> remove = new ArrayList<>();
        for (int i = curIdx + 1; i < count; i++) {
            MediaItem item = player.getMediaItemAt(i);
            String fid = item.mediaId;
            String fTitle = item.mediaMetadata.title == null ? "" : item.mediaMetadata.title.toString();
            String fArtist = item.mediaMetadata.artist == null ? "" : item.mediaMetadata.artist.toString();
            String fKey = normalizeSongKey(fTitle, fArtist);
            boolean duplicate = !seenIds.add(fid)
                || (repeatDays > 0 && recentlyHeard(fid, fTitle, fArtist))
                || (!fKey.isEmpty() && matchesAnySongKey(seenKeys, fKey));
            if (duplicate) remove.add(i);
            else if (!fKey.isEmpty()) seenKeys.add(fKey);
        }
        for (int i = remove.size() - 1; i >= 0; i--) {
            player.removeMediaItem(remove.get(i));
        }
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
        Iterator<String> keys = history.keys();
        while (keys.hasNext()) {
            JSONObject ev = history.optJSONObject(keys.next());
            if (ev == null || ev.optLong("at") <= cutoff) continue;
            JSONObject tr = ev.optJSONObject("track");
            if (tr == null) continue;
            String histKey = normalizeSongKey(tr.optString("title"), tr.optString("artist"));
            if (sameSongKeys(histKey, targetKey)) return true;
        }
        return false;
    }
    private List<MediaItem> items(JSONArray tracks, String currentId) throws Exception {
        return items(tracks, currentId, false);
    }
    private List<MediaItem> items(JSONArray tracks, String currentId, boolean ignoreRepeat) throws Exception {
        if (tracks.length() > 200) throw new IllegalArgumentException("Fila acima de 200 faixas.");
        List<MediaItem> items = new ArrayList<>(); Set<String> ids = new HashSet<>(); List<String> songs = new ArrayList<>();
        if (!ignoreRepeat && player != null && currentId != null && !currentId.isEmpty()) {
            MediaItem active = player.getCurrentMediaItem();
            if (active != null && currentId.equals(active.mediaId)) {
                String activeKey = mediaSongKey(active);
                if (!activeKey.isEmpty()) songs.add(activeKey);
            }
        }
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject track = tracks.getJSONObject(i);
            String id = track.getString("ytId");
            String title = track.optString("title");
            String artist = track.optString("artist");
            if (!id.matches("[A-Za-z0-9_-]{11}")) throw new IllegalArgumentException("ID de faixa inválido.");
            if (reportedUnplayable.contains(id)) continue;
            if (!ids.add(id)) continue;
            String songKey = normalizeSongKey(title, artist);
            if (id.equals(currentId)) {
                if (!songKey.isEmpty() && !matchesAnySongKey(songs, songKey)) songs.add(songKey);
                items.add(playableTrack(track, id));
                continue;
            }
            if (!ignoreRepeat && (recentlyHeard(id, title, artist) || "dislike".equals(feedback.kind(id)))) continue;
            if (!ignoreRepeat && !songKey.isEmpty() && matchesAnySongKey(songs, songKey)) continue;
            if (!songKey.isEmpty()) songs.add(songKey);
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
            case "syncPolicy": {
                repeatDays = Math.max(0, Math.min(10, input.optInt("repeatDays", repeatDays)));
                JSONArray recent = input.optJSONArray("recent");
                if (recent != null) {
                    int limit = Math.min(recent.length(), 200);
                    for (int i = 0; i < limit; i++) {
                        JSONObject entry = recent.optJSONObject(i);
                        if (entry == null) continue;
                        String id = entry.optString("id");
                        long at = entry.optLong("at");
                        if (!id.matches("[A-Za-z0-9_-]{11}") || at <= 0) continue;
                        JSONObject existing = history.optJSONObject(id);
                        if (existing != null && existing.optLong("at") >= at && existing.optJSONObject("track") != null) continue;
                        JSONObject tr = existing != null && existing.optJSONObject("track") != null
                            ? existing.optJSONObject("track")
                            : new JSONObject().put("id", "yt:" + id).put("ytId", id)
                                .put("title", entry.optString("title"))
                                .put("artist", entry.optString("artist"));
                        recordHistoryEntry(id, tr, existing != null ? existing.optDouble("seconds", 1.0) : 1.0, at, at);
                    }
                }
                pruneUpcomingDuplicates();
                break;
            }
            case "queue": {
                String currentId = player.getCurrentMediaItem() == null ? "" : player.getCurrentMediaItem().mediaId;
                String selected = input.getString("selected");
                boolean preserve = input.optBoolean("preserve");
                boolean ignoreRepeat = input.optBoolean("ignoreRepeat");
                // A response delayed by a suspended web view must not rewind an autonomous transition.
                if (preserve && !currentId.equals(input.optString("expected"))) return;
                repeatDays = Math.max(0, Math.min(10, input.optInt("repeatDays", repeatDays)));
                if (!preserve) sessionIgnoreRepeat = ignoreRepeat;
                JSONArray rawTracks = input.getJSONArray("tracks");
                if (!ignoreRepeat && !selected.equals(currentId)) {
                    String selTitle = null, selArtist = null;
                    for (int i = 0; i < rawTracks.length(); i++) {
                        JSONObject tr = rawTracks.optJSONObject(i);
                        if (tr != null && selected.equals(tr.optString("ytId"))) {
                            selTitle = tr.optString("title");
                            selArtist = tr.optString("artist");
                            break;
                        }
                    }
                    if (recentlyHeard(selected, selTitle, selArtist)) throw new IllegalArgumentException("Faixa dentro do intervalo sem repetição.");
                }
                List<MediaItem> incoming = items(rawTracks, currentId, ignoreRepeat);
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
