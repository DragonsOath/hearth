package com.dragonsoath.hearth.notices

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the phone and Hearth say to each other about notifications, in the shapes Hearth's route uses. */
class NoticeProtocolTest {
    private val answer = """
        {"notices":[
          {"id":12,"category":"ember-done","title":"Ember finished a task","body":"Sonarr is updated.","severity":"info","path":"/ask/abc","at":"2026-12-28T15:00:00Z"},
          {"id":11,"category":"critical","title":"Critical: Plex is not answering","body":"It stopped answering.\nHearth on Home.","severity":"critical","path":"/incidents/inc-1"},
          {"id":0,"category":"critical","title":"no id","body":"","severity":"info","path":"/"},
          {"id":13,"category":"critical","title":"  ","body":"no title","severity":"info","path":"/"},
          {"id":14,"category":"Not A Category!","title":"odd category","body":"","severity":"info","path":"/"},
          {"id":15,"category":"weekly","title":"Your week","body":"A quiet week.","severity":"loud","path":"https://evil.example.com/x"},
          "nonsense"],
         "cursor":15,
         "categories":[
          {"id":"critical","name":"Systems down","description":"A machine offline.","importance":"high"},
          {"id":"weekly","name":"Weekly summary","description":"One quiet note.","importance":"low"},
          {"id":"brand-new","name":"A new kind","description":"","importance":"odd"},
          {"id":"","name":"no id","importance":"high"},
          {"id":"no-name","name":" ","importance":"high"}]}
    """.trimIndent()

    @Test fun readsNotificationsOldestFirstAndSkipsWhatIsNotOne() {
        val list = NoticeProtocol.notices(answer)
        assertEquals(listOf(11L, 12L, 15L), list.map { it.id })
        val critical = list[0]
        assertEquals("critical", critical.category)
        assertEquals("Critical: Plex is not answering", critical.title)
        assertEquals("critical", critical.severity)
        assertEquals("/incidents/inc-1", critical.path)
        assertEquals("/ask/abc", list[1].path)
        // An unknown severity is an ordinary one, and a link to somewhere else opens Home.
        assertEquals("info", list[2].severity)
        assertEquals("/", list[2].path)
    }

    @Test fun nonsenseIsNoNotifications() {
        assertTrue(NoticeProtocol.notices("not json").isEmpty())
        assertTrue(NoticeProtocol.notices("{}").isEmpty())
        assertTrue(NoticeProtocol.notices("""{"notices":"none"}""").isEmpty())
    }

    @Test fun asksNextTimeFromWhereHearthSays() {
        assertEquals(15L, NoticeProtocol.cursor(answer, 9))
        // Nothing new: Hearth says the same place again.
        assertEquals(9L, NoticeProtocol.cursor("""{"notices":[],"cursor":9}""", 9))
        // Hearth started over (its database was put back from a backup): the phone follows.
        assertEquals(0L, NoticeProtocol.cursor("""{"notices":[],"cursor":0}""", 500))
        // An answer without a place, or nonsense, keeps the phone's own.
        assertEquals(9L, NoticeProtocol.cursor("""{"notices":[]}""", 9))
        assertEquals(9L, NoticeProtocol.cursor("not json", 9))
        assertEquals(9L, NoticeProtocol.cursor("""{"cursor":-4}""", 9))
    }

    @Test fun theQuestionNamesTheLastOneShown() {
        assertEquals("/api/app-notify/inbox?after=15&wait=50", NoticeProtocol.inboxPath(15, 50))
        assertEquals("/api/app-notify/inbox?after=0&wait=0", NoticeProtocol.inboxPath(-3, -1))
        assertEquals("/api/app-notify/inbox?after=7&wait=50", NoticeProtocol.inboxPath(7, 900))
    }

    @Test fun readsTheCategoriesHearthNames() {
        val list = NoticeProtocol.categories(answer)
        assertEquals(listOf("critical", "weekly", "brand-new"), list.map { it.id })
        assertEquals("Systems down", list[0].name)
        assertEquals("high", list[0].importance)
        assertEquals("low", list[1].importance)
        // An importance the phone does not know is the ordinary one.
        assertEquals("default", list[2].importance)
        assertTrue(NoticeProtocol.categories("not json").isEmpty())
        assertTrue(NoticeProtocol.categories(null).isEmpty())
    }

    @Test fun savedCategoriesComeBackAsTheyWere() {
        val list = NoticeProtocol.categories(answer)
        assertEquals(list, NoticeProtocol.categories(NoticeProtocol.categoriesJson(list)))
        assertEquals(
            NoticeProtocol.DEFAULTS,
            NoticeProtocol.categories(NoticeProtocol.categoriesJson(NoticeProtocol.DEFAULTS)),
        )
    }

    @Test fun everyKindOfMessageHasItsOwnCategoryWithAPlainName() {
        val names = NoticeProtocol.DEFAULTS.associate { it.id to it.name }
        assertEquals("Systems down", names["critical"])
        assertEquals("Needs your attention", names["needs-you"])
        assertEquals("Fixed automatically", names["auto-repaired"])
        assertEquals("Repair didn't hold", names["repair-failed"])
        assertEquals("Titles grabbed", names["titles-grabbed"])
        assertEquals("New in your library", names["media-arrivals"])
        assertEquals("Requests waiting for you", names["requests-waiting"])
        assertEquals("Hearth updates", names["hearth-updates"])
        assertEquals("Long work", names["long-work"])
        assertEquals("Weekly summary", names["weekly"])
        assertEquals("Ember finished a task", names["ember-done"])
        // No two share a channel, and the approvals' own channel is the one they already use.
        val channels = NoticeProtocol.DEFAULTS.map { NoticeProtocol.channelId(it.id) }
        assertEquals(channels.size, channels.toSet().size)
        assertEquals("requests-waiting", NoticeProtocol.channelId("requests-waiting"))
        assertEquals("notice-critical", NoticeProtocol.channelId("critical"))
    }

    @Test fun aKindThePhoneDoesNotKnowGoesUnderOtherMessages() {
        assertEquals("critical", NoticeProtocol.known("critical", NoticeProtocol.DEFAULTS))
        assertEquals("other", NoticeProtocol.known("something-new", NoticeProtocol.DEFAULTS))
    }

    @Test fun aTapOpensOnlyAPageOfHearth() {
        assertEquals("/incidents/abc", NoticeProtocol.safePath("/incidents/abc"))
        assertEquals("/settings#about", NoticeProtocol.safePath("/settings#about"))
        assertEquals("/#needs-you", NoticeProtocol.safePath("/#needs-you"))
        assertEquals("/", NoticeProtocol.safePath(null))
        assertEquals("/", NoticeProtocol.safePath(""))
        assertEquals("/", NoticeProtocol.safePath("https://evil.example.com/"))
        assertEquals("/", NoticeProtocol.safePath("//evil.example.com/x"))
        assertEquals("/", NoticeProtocol.safePath("javascript:alert(1)"))
        assertEquals("/", NoticeProtocol.safePath("/a b"))
        assertEquals("/", NoticeProtocol.safePath("/a\\b"))
        assertEquals("/", NoticeProtocol.safePath("/" + "x".repeat(400)))
    }

    @Test fun onlyHearthsOwnKeyAndIdAreKept() {
        assertTrue(NoticeProtocol.validKey("dcn_" + "a".repeat(43)))
        // The Request line's key and an access key are not this phone's notification key.
        assertFalse(NoticeProtocol.validKey("dcr_" + "a".repeat(43)))
        assertFalse(NoticeProtocol.validKey("dc_" + "a".repeat(43)))
        assertFalse(NoticeProtocol.validKey("dcn_short"))
        assertFalse(NoticeProtocol.validKey(""))
        assertTrue(NoticeProtocol.validId("app-1a2b3c4d"))
        assertFalse(NoticeProtocol.validId("app"))
        assertFalse(NoticeProtocol.validId("discord-1a2b3c4d"))
        assertFalse(NoticeProtocol.validId("app-1a2b3c4d/../x"))
    }

    @Test fun thePageIsToldTheStatusAndNeverAKey() {
        val s = JSONObject(
            NoticeProtocol.statusJson(
                supported = true, on = true, id = "app-1a2b3c4d", permission = "granted",
                muted = listOf("weekly"), phone = "Google Pixel 9",
            ),
        )
        assertTrue(s.getBoolean("supported"))
        assertTrue(s.getBoolean("on"))
        assertEquals("app-1a2b3c4d", s.getString("id"))
        assertEquals("granted", s.getString("permission"))
        assertEquals("weekly", s.getJSONArray("muted").getString(0))
        assertEquals(setOf("supported", "on", "id", "permission", "muted", "phone"), s.keySet())
        // Off, never turned on: no id.
        val off = JSONObject(NoticeProtocol.statusJson(true, false, null, "ask", emptyList(), "Pixel"))
        assertTrue(off.isNull("id"))
    }
    @Test fun aProblemHasAskEmberWithTheQuestionTypedIn() {
        val down = NoticeProtocol.Notice(1, "critical", "Critical: Radarr is not answering", "", "critical", "/incidents/inc-1")
        val path = NoticeProtocol.askPath(down)!!
        assertTrue(path.startsWith("/incidents/inc-1?ask="))
        val question = java.net.URLDecoder.decode(path.substringAfter("ask="), "UTF-8")
        assertEquals("Hearth told me: \"Critical: Radarr is not answering\". What's wrong, and can you fix it?", question)
        assertEquals(path, NoticeProtocol.safePath(path))
        // A page that already has a question mark gets "&".
        assertTrue(NoticeProtocol.askPath(down.copy(category = "needs-you", path = "/apps?id=radarr"))!!.startsWith("/apps?id=radarr&ask="))
    }

    @Test fun onlyProblemsHaveAskEmber() {
        for (c in listOf("media-arrivals", "hearth-updates", "titles-grabbed", "ember-done", "weekly")) {
            assertEquals(null, NoticeProtocol.askPath(NoticeProtocol.Notice(1, c, "New: Show S01E02", "", "info", "/")))
        }
    }

    @Test fun aLongTitleStillMakesAPageHearthOpens() {
        val long = NoticeProtocol.Notice(1, "repair-failed", "Ü".repeat(160), "", "warning", "/incidents/x")
        val path = NoticeProtocol.askPath(long)!!
        assertTrue(path.length <= 300)
        assertEquals(path, NoticeProtocol.safePath(path))
        assertTrue(path.contains("ask="))
    }
}
