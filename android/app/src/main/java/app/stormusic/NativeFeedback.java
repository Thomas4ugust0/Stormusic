package app.stormusic;

import org.json.JSONArray;
import org.json.JSONObject;

/** Explicit votes survive a suspended WebView. Revisions prevent stale UI writes. */
final class NativeFeedback {
    private final JSONObject votes;
    private long revision;

    NativeFeedback(String raw) {
        JSONObject state;
        try { state = new JSONObject(raw); } catch (Exception ignored) { state = new JSONObject(); }
        votes = state.optJSONObject("votes") == null ? new JSONObject() : state.optJSONObject("votes");
        revision = state.optLong("revision");
    }
    long revision() { return revision; }
    String kind(String id) { JSONObject vote = votes.optJSONObject(id); return vote == null ? "unlike" : vote.optString("kind", "unlike"); }
    JSONObject snapshot() throws Exception { return new JSONObject().put("revision", revision).put("votes", votes); }
    private void validate(JSONObject track, String kind) throws Exception {
        if (!track.getString("ytId").matches("[A-Za-z0-9_-]{11}")
            || !("like".equals(kind) || "dislike".equals(kind) || "unlike".equals(kind)))
            throw new IllegalArgumentException("Avaliação inválida.");
    }
    private void put(JSONObject track, String kind) throws Exception {
        String id = track.getString("ytId");
        if (kind.equals(kind(id))) return;
        votes.put(id, new JSONObject().put("kind", kind).put("track", track)
            .put("at", System.currentTimeMillis()).put("revision", ++revision));
    }
    String react(JSONObject track, String action) throws Exception {
        validate(track, action);
        String kind = "like".equals(action) && "like".equals(kind(track.getString("ytId"))) ? "unlike" : action;
        put(track, kind);
        return kind;
    }
    boolean sync(JSONArray incoming, long expectedRevision) throws Exception {
        if (expectedRevision != revision) return false;
        if (incoming.length() > 200) throw new IllegalArgumentException("Avaliações demais.");
        // Validate the whole batch before mutating anything.
        for (int i = 0; i < incoming.length(); i++) {
            JSONObject vote = incoming.getJSONObject(i);
            validate(vote.getJSONObject("track"), vote.getString("kind"));
        }
        for (int i = 0; i < incoming.length(); i++) {
            JSONObject vote = incoming.getJSONObject(i);
            put(vote.getJSONObject("track"), vote.getString("kind"));
        }
        return true;
    }
}
