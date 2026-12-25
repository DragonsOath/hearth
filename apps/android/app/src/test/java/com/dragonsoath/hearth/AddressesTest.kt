package com.dragonsoath.hearth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Which of a Hearth's addresses the app uses: home first, then Tailscale, never a dead end. */
class AddressesTest {
    private val lan = "http://192.168.1.77:7600"
    private val tailscale = "http://100.101.5.9:7600"
    private val internet = "https://hearth-home.example.com"

    @Test fun readsAnAddressAsTyped() {
        assertEquals("http://192.168.1.10:7600", Addresses.origin(" 192.168.1.10:7600 "))
        assertEquals("http://192.168.1.10:7600", Addresses.origin("http://192.168.1.10:7600/settings#devices"))
        assertEquals("https://hearth.example.com", Addresses.origin("https://hearth.example.com/"))
        assertEquals("http://homeserver:7600", Addresses.origin("homeserver:7600"))
        assertNull(Addresses.origin(""))
        assertNull(Addresses.origin("http://"))
    }

    @Test fun knowsHomeTailscaleAndTheInternetApart() {
        for (home in listOf(lan, "http://10.0.0.5:7600", "http://172.20.1.4", "http://homeserver:7600", "http://hearth.local", "http://nas.lan:7600"))
            assertEquals(home, "home", Addresses.kind(home))
        for (ts in listOf(tailscale, "http://100.64.0.1:7600", "https://homeserver.tail1a2b3c.ts.net"))
            assertEquals(ts, "tailscale", Addresses.kind(ts))
        for (out in listOf(internet, "http://203.0.113.9:7600", "http://100.128.0.1", "https://172.32.0.1"))
            assertEquals(out, "internet", Addresses.kind(out))
    }

    @Test fun aQrCodeCarriesTheOtherAddressesToo() {
        val link = Addresses.parsePairLink(
            "$lan/pair?code=ABCD-EFGH&alt=" + java.net.URLEncoder.encode("$tailscale,$internet", "UTF-8"),
        )!!
        assertEquals(lan, link.origin)
        assertEquals("ABCD-EFGH", link.code)
        assertEquals(listOf(tailscale, internet), link.others)
        // An older Hearth's code has no others, and still works.
        assertEquals(Addresses.PairLink(internet, "X1", emptyList()), Addresses.parsePairLink("$internet/pair?code=X1"))
        // Not a Hearth sign-in link.
        assertNull(Addresses.parsePairLink("https://example.com/other?code=1"))
        assertNull(Addresses.parsePairLink("$lan/pair"))
        assertNull(Addresses.parsePairLink("ftp://192.168.1.77/pair?code=1"))
        assertNull(Addresses.parsePairLink("just words"))
    }

    @Test fun triesHomeThenTailscaleAndLeavesTheInternetOut() {
        val all = listOf(internet, tailscale, lan, lan)
        assertEquals(listOf(lan, tailscale, internet), Addresses.inOrder(all))
        assertEquals(listOf(lan, tailscale), Addresses.homeOnes(all))
        assertEquals(emptyList<String>(), Addresses.homeOnes(listOf(internet)))
    }

    @Test fun usesTheFirstAddressThatAnswers() {
        val homes = listOf(lan, tailscale)
        // At home: the home network answers.
        assertEquals(lan, Addresses.firstReachable(homes) { true })
        // Away, with Tailscale on: only that one does.
        assertEquals(tailscale, Addresses.firstReachable(homes) { it == tailscale })
        // An address that fails outright is the same as one that does not answer.
        assertEquals(tailscale, Addresses.firstReachable(homes) { if (it == lan) throw java.io.IOException("no route") else true })
        // Away with Tailscale off: nothing, said plainly by the app instead of a dead page.
        assertNull(Addresses.firstReachable(homes) { false })
    }

    @Test fun keepsTheListBetweenRestarts() {
        val homes = listOf(lan, tailscale)
        assertEquals(homes, Addresses.split(Addresses.join(homes)))
        assertEquals(emptyList<String>(), Addresses.split(null))
    }
}
