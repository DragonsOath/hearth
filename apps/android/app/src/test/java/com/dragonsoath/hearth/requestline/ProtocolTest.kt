package com.dragonsoath.hearth.requestline

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the phone and Hearth say to each other, in the shapes Hearth's routes use. */
class ProtocolTest {
    private val answer = """
        {"ok":true,"config":{"enabled":true,"mode":"line","allowed":["+15550102233","5550104455"],
        "blocked":["+15550109999"],"hints":["get","movie"]},
        "messages":[{"id":7,"to":"+15550102233","body":"Approved: Dune (2021)."},
                    {"id":0,"to":"+15550102233","body":"no id"},
                    {"id":8,"to":"72645","body":"a short code"},
                    {"id":9,"to":"+15550102233","body":"  "},
                    "nonsense"]}
    """.trimIndent()

    @Test fun readsWhoMayTextFromHearthsAnswer() {
        val c = Protocol.config(answer)!!
        assertTrue(c.enabled)
        assertEquals("line", c.mode)
        assertEquals(listOf("+15550102233", "5550104455"), c.allowed)
        assertEquals(listOf("+15550109999"), c.blocked)
        assertEquals(listOf("get", "movie"), c.hints)
    }

    @Test fun anAnswerWithoutAConfigKeepsTheOldOne() {
        assertNull(Protocol.config("""{"ok":true}"""))
        assertNull(Protocol.config("not json"))
    }

    @Test fun nothingSavedMeansOff() {
        assertFalse(Protocol.savedConfig(null).enabled)
        assertFalse(Protocol.savedConfig("").enabled)
        assertFalse(Protocol.savedConfig("{broken").enabled)
        // An unknown mode is read as the careful one: the owner's own phone.
        assertEquals("own", Protocol.config("""{"config":{"enabled":true,"mode":"everything"}}""")!!.mode)
    }

    @Test fun aSavedConfigComesBackAsItWas() {
        val c = Protocol.config(answer)!!
        assertEquals(c, Protocol.savedConfig(Protocol.configJson(c)))
    }

    @Test fun readsWhatWaitsForTheOwner() {
        val a = Protocol.approvals("""{"messages":[],"approvals":[{"id":"r1","words":"Mary asked for Dune (2021)"},{"id":"","words":"x"}]}""")
        assertEquals(listOf(Approvals.Waiting("r1", "Mary asked for Dune (2021)")), a)
        // An older Hearth, or a phone just for requests: nothing waits here.
        assertEquals(emptyList<Approvals.Waiting>(), Protocol.approvals("""{"messages":[]}"""))
        assertEquals(emptyList<Approvals.Waiting>(), Protocol.approvals("not json"))
    }

    @Test fun readsWhoseAnswerToPassOn() {
        val c = Protocol.config("""{"config":{"enabled":true,"mode":"own","answering":["5550102233"]}}""")!!
        assertEquals(listOf("5550102233"), c.answering)
        assertEquals(c, Protocol.savedConfig(Protocol.configJson(c)))
        // An older Hearth says nothing: nobody's bare reply leaves.
        assertEquals(emptyList<String>(), Protocol.config("""{"config":{"enabled":true}}""")!!.answering)
    }

    @Test fun sendsOnlyTextsWithAnIdAPersonsNumberAndWords() {
        assertEquals(
            listOf(Protocol.Outgoing(7, "+15550102233", "Approved: Dune (2021).")),
            Protocol.outgoing(answer),
        )
        assertEquals(emptyList<Protocol.Outgoing>(), Protocol.outgoing("not json"))
        assertEquals(emptyList<Protocol.Outgoing>(), Protocol.outgoing("{}"))
    }

    @Test fun handsATextOverInTheShapeHearthTakes() {
        val body = JSONObject(Protocol.incomingBody(Protocol.Incoming("+15550102233", "can you get Dune", "sms-1")))
        assertEquals(setOf("from", "body", "ref", "via"), body.keySet())
        // A Hearth from before chat messages takes only the first three: the plain shape.
        assertEquals(
            setOf("from", "body", "ref"),
            JSONObject(Protocol.incomingBody(Protocol.Incoming("+15550102233", "hi", "chat-1", "chat", "t", "g"), plain = true)).keySet(),
        )
        assertFalse(JSONObject(Protocol.sentBody(true, null, picture = true, via = "mms", plain = true)).has("via"))
        assertEquals("can you get Dune", body.getString("body"))
        assertEquals(2000, JSONObject(Protocol.incomingBody(Protocol.Incoming("1", "x".repeat(5000), "r"))).getString("body").length)
        assertEquals("""{"ok":true}""", Protocol.sentBody(true, "ignored when it worked"))
        assertEquals("No signal", JSONObject(Protocol.sentBody(false, "No signal")).getString("error"))
    }

    @Test fun knowsWhichTextsComeWithAPictureAndSaysWhetherItWent() {
        val out = Protocol.outgoing(
            """{"messages":[{"id":3,"to":"+15550102233","body":"New on the Vault","picture":true},
               {"id":4,"to":"+15550102233","body":"Approved"}]}""",
        )
        assertEquals(listOf(true, false), out.map { it.picture })
        assertTrue(JSONObject(Protocol.sentBody(true, null, picture = true)).getBoolean("picture"))
        assertFalse(JSONObject(Protocol.sentBody(true, null, picture = false)).getBoolean("picture"))
        assertFalse(JSONObject(Protocol.sentBody(true, null)).has("picture"))
    }

    @Test fun aChatMessageKeepsWhereItsReplyGoesWhileItWaits() {
        val chat = Protocol.Incoming(
            "+15550102233", "can you get Dune", "chat-1", via = "chat",
            thread = "com.google.android.apps.messaging|conv-7", group = "Family",
        )
        val sms = Protocol.Incoming("+15550104455", "add Tracker", "sms-2")
        val queue = Protocol.enqueue(Protocol.enqueue(null, chat), sms)
        assertEquals(listOf(chat, sms), Protocol.queue(queue))
        assertEquals(listOf(sms), Protocol.queue(Protocol.without(queue, "chat-1")))
        val sent = JSONObject(Protocol.incomingBody(chat))
        assertEquals("chat", sent.getString("via"))
        assertEquals("Family", sent.getString("group"))
        assertEquals("com.google.android.apps.messaging|conv-7", sent.getString("thread"))
        // A plain text says how it was seen, and names no conversation.
        val plain = JSONObject(Protocol.incomingBody(sms))
        assertEquals("sms", plain.getString("via"))
        assertFalse(plain.has("thread") || plain.has("group"))
    }

    @Test fun hearthSaysWhoIsOnTheListByNameAndWhereAReplyGoes() {
        val answer = """{"config":{"enabled":true,"mode":"own","allowed":["+15550102233"],"blocked":[],
            "hints":["get"],"people":[{"name":"Mary","phone":"+15550102233"},{"name":"","phone":"1"},
            {"name":"Bank","phone":"72727"}]},
            "messages":[{"id":5,"to":"+15550102233","body":"Approved","thread":"pkg|conv-7"},
            {"id":6,"to":"+15550102233","body":"New on the server","picture":true}]}"""
        val config = Protocol.config(answer)!!
        assertEquals(listOf(Chat.Person("Mary", "+15550102233")), config.people)
        // Kept between restarts with the rest.
        assertEquals(config, Protocol.savedConfig(Protocol.configJson(config)))
        val out = Protocol.outgoing(answer)
        assertEquals(listOf("pkg|conv-7", null), out.map { it.thread })
        assertEquals("chat", JSONObject(Protocol.sentBody(true, null, via = "chat")).getString("via"))
        assertFalse(JSONObject(Protocol.sentBody(true, null)).has("via"))
    }

    @Test fun onlyHearthsOwnKeysAreKept() {
        assertTrue(Protocol.validKey("dcr_" + "a".repeat(43)))
        assertFalse(Protocol.validKey("dc_" + "a".repeat(43)))
        assertFalse(Protocol.validKey("dcr_short"))
        assertFalse(Protocol.validKey("dcr_" + "a".repeat(43) + " extra"))
        assertFalse(Protocol.validKey(""))
    }

    @Test fun textsWaitInOrderAndTheOldestGoFirstWhenThereAreTooMany() {
        var q: String? = null
        for (i in 1..4) q = Protocol.enqueue(q, Protocol.Incoming("+15550102233", "text $i", "ref-$i"), cap = 3)
        assertEquals(listOf("ref-2", "ref-3", "ref-4"), Protocol.queue(q).map { it.ref })
        // The same text delivered twice waits once.
        q = Protocol.enqueue(q, Protocol.Incoming("+15550102233", "text 3", "ref-3"), cap = 3)
        assertEquals(listOf("ref-2", "ref-4", "ref-3"), Protocol.queue(q).map { it.ref })
        q = Protocol.without(q, "ref-4")
        assertEquals(listOf("ref-2", "ref-3"), Protocol.queue(q).map { it.ref })
        assertEquals(emptyList<Protocol.Incoming>(), Protocol.queue("broken"))
    }

    @Test fun aTextIsRememberedAsSentSoItIsNeverSentTwice() {
        var sent: String? = null
        for (id in listOf(5L, 6L, 5L, 7L)) sent = Protocol.remember(sent, id, cap = 2)
        assertEquals(listOf(6L, 7L), Protocol.sentIds(sent))
        assertEquals(emptyList<Long>(), Protocol.sentIds("broken"))
    }
}
