package app.stormusic;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public final class AppUpdaterTest {
    @Test public void allowlistRestrictsDownloadsToStormusicGitHubAndCdn() {
        assertTrue(AppUpdater.isAllowedUrl("https://github.com/Thomas4ugust0/Stormusic/releases/download/channel-stable/Stormusic-stable.apk"));
        assertTrue(AppUpdater.isAllowedUrl("https://objects.githubusercontent.com/github-production-release-asset-123/Stormusic.apk"));
        assertFalse(AppUpdater.isAllowedUrl("http://github.com/Thomas4ugust0/Stormusic/releases/download/v1/a.apk"));
        assertFalse(AppUpdater.isAllowedUrl("https://github.com/someone-else/evil/releases/download/v1/a.apk"));
        assertFalse(AppUpdater.isAllowedUrl("https://evil.example/Stormusic.apk"));
    }

    @Test public void statusEvaluationHandlesUpgradesChannelSwitchAndBetaOptOutDowngrade() {
        assertEquals("available", AppUpdater.evaluateStatus(10, "stable", "stable", 11, "1.3.0", "1.4.0"));
        assertEquals("up_to_date", AppUpdater.evaluateStatus(10, "stable", "stable", 10, "1.3.0", "1.3.0"));
        assertEquals("available", AppUpdater.evaluateStatus(10, "stable", "beta", 11, "1.3.0", "1.4.0-beta.1"));
        assertEquals("up_to_date", AppUpdater.evaluateStatus(27, "beta", "beta", 27, "1.5.0", "1.5.0-beta.2faa9ee"));
        assertEquals("available", AppUpdater.evaluateStatus(27, "beta", "beta", 28, "1.5.0", "1.5.0-beta.abc1234"));
        assertEquals("available", AppUpdater.evaluateStatus(10, "beta", "stable", 10, "1.3.0-beta.1", "1.3.0"));
        assertEquals("available", AppUpdater.evaluateStatus(11, "beta", "stable", 12, "1.4.0-beta.1", "1.4.0"));
        assertEquals("downgrade_pending", AppUpdater.evaluateStatus(11, "beta", "stable", 10, "1.4.0-beta.1", "1.3.0"));
    }

    @Test public void parseNotesStripsMarkdownHeadingsAndHashes() throws Exception {
        JSONArray notes = AppUpdater.parseNotes("# Novidades\n- Player sem travamentos\n• Canal beta configurável\nSHA256: abcdef\n");
        assertEquals(2, notes.length());
        assertEquals("Player sem travamentos", notes.getString(0));
        assertEquals("Canal beta configurável", notes.getString(1));
    }

    @Test public void parseGitHubReleaseSelectsMatchingChannelWithApkAsset() throws Exception {
        JSONArray releases = new JSONArray()
            .put(new JSONObject()
                .put("tag_name", "v1.4.0-beta.1")
                .put("name", "Stormusic 1.4.0 Beta 1")
                .put("prerelease", true)
                .put("draft", false)
                .put("body", "versionCode: 11\n- Novo recurso beta")
                .put("assets", new JSONArray().put(new JSONObject()
                    .put("name", "Stormusic-beta.apk")
                    .put("size", 25000000)
                    .put("browser_download_url", "https://github.com/Thomas4ugust0/Stormusic/releases/download/v1.4.0-beta.1/Stormusic-beta.apk"))))
            .put(new JSONObject()
                .put("tag_name", "v1.3.0")
                .put("name", "Stormusic 1.3.0")
                .put("prerelease", false)
                .put("draft", false)
                .put("body", "versionCode: 10\n- Correção estável")
                .put("assets", new JSONArray().put(new JSONObject()
                    .put("name", "Stormusic-stable.apk")
                    .put("size", 24000000)
                    .put("browser_download_url", "https://github.com/Thomas4ugust0/Stormusic/releases/download/v1.3.0/Stormusic-stable.apk"))));

        JSONObject stable = AppUpdater.parseGitHubRelease(releases, "stable");
        assertNotNull(stable);
        assertEquals("1.3.0", stable.getString("version"));
        assertEquals(10, stable.getInt("versionCode"));

        JSONObject beta = AppUpdater.parseGitHubRelease(releases, "beta");
        assertNotNull(beta);
        assertEquals("1.4.0-beta.1", beta.getString("version"));
        assertEquals(11, beta.getInt("versionCode"));
    }
}
