package app.stormusic;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class NativeFeedbackTest {
    private JSONObject track(String id) throws Exception { return new JSONObject().put("ytId", id).put("id", "yt:" + id).put("title", "Song").put("artist", "Artist"); }
    private JSONArray vote(JSONObject track, String kind) throws Exception { return new JSONArray().put(new JSONObject().put("track", track).put("kind", kind)); }

    @Test public void notificationVotesToggleAndSurviveServiceRestart() throws Exception {
        NativeFeedback feedback = new NativeFeedback("{}"); JSONObject song = track("native00001");
        assertEquals("like", feedback.react(song, "like")); assertEquals(1, feedback.revision());
        assertEquals("unlike", feedback.react(song, "like")); assertEquals(2, feedback.revision());
        assertEquals("dislike", feedback.react(song, "dislike")); assertEquals(3, feedback.revision());
        NativeFeedback restored = new NativeFeedback(feedback.snapshot().toString());
        assertEquals("dislike", restored.kind("native00001")); assertEquals(3, restored.revision());
        assertEquals("like", restored.react(song, "like")); assertEquals(4, restored.revision());
        assertEquals("Artist", restored.snapshot().getJSONObject("votes").getJSONObject("native00001").getJSONObject("track").getString("artist"));
    }
    @Test public void staleWebViewCannotOverwriteNotificationFeedback() throws Exception {
        NativeFeedback feedback = new NativeFeedback("{}"); JSONObject song = track("native00001");
        assertTrue(feedback.sync(vote(song, "like"), 0)); assertEquals(1, feedback.revision());
        feedback.react(song, "dislike");
        assertFalse(feedback.sync(vote(song, "like"), 1));
        assertEquals("dislike", feedback.kind("native00001"));
        assertTrue(feedback.sync(vote(song, "dislike"), 2));
        assertEquals("unchanged feedback must not produce duplicate events", 2, feedback.revision());
    }
    @Test public void invalidBatchDoesNotPartiallyApplyVotes() throws Exception {
        NativeFeedback feedback = new NativeFeedback("{}");
        JSONArray batch = vote(track("native00001"), "like");
        batch.put(new JSONObject().put("track", track("invalid/id")).put("kind", "like"));
        try { feedback.sync(batch, 0); fail("invalid ID accepted"); } catch (IllegalArgumentException expected) { }
        assertEquals(0, feedback.revision()); assertEquals("unlike", feedback.kind("native00001"));
        try { feedback.react(track("native00001"), "unknown"); fail("invalid action accepted"); } catch (IllegalArgumentException expected) { }
        assertEquals(0, feedback.revision());
    }
}
