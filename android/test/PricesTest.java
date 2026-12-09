package com.crammer.app;

/**
 * Desktop check of which price the widget keeps (no network, no Android):
 *   javac -d /tmp/pt src/com/crammer/app/Prices.java test/PricesTest.java && java -cp /tmp/pt com.crammer.app.PricesTest
 */
public class PricesTest {
    private static int failed;

    private static void is(String what, double want) {
        Prices.Quote q = Prices.get("T");
        double got = q == null ? 0 : q.last;
        if (got != want) failed++;
        System.out.println((got == want ? "ok    " : "WRONG ") + what + ": " + got + (got == want ? "" : " (should be " + want + ")"));
    }

    public static void main(String[] args) {
        Prices.setLast("T", 100, 1000);
        is("the first price is shown", 100);
        Prices.setLast("T", 101, 1250);
        is("a newer one replaces it", 101);
        Prices.setLast("T", 99, 1249);
        is("an older one arriving late is dropped", 101);
        Prices.setLast("T", 102, 1250);
        is("one from the same moment is taken", 102);
        Prices.setLast("T", 0, 2000);
        is("a price of zero is never shown", 102);
        Prices.setLast("T", 103, 0);
        is("a price without a time is taken as it comes", 103);
        Prices.setLast("T", 98, 1100);
        is("and doesn't change what counts as older", 103);
        // the current price asked for on connect, arriving after the feed has already moved on
        Prices.setLast("T", 104, 5000);
        Prices.setLast("T", 97, 4000);
        is("a late answer to 'what is the price now' doesn't undo the feed", 104);
        // a new connection: whatever comes first is shown, even if its time is behind the old one's
        Prices.newStream();
        is("a new connection keeps the price until something arrives", 104);
        Prices.setLast("T", 105, 3000);
        is("and then shows what arrives, whatever its time", 105);
        Prices.setLast("T", 96, 2999);
        is("ordering works again from there", 105);
        System.out.println(failed == 0 ? "ALL OK" : failed + " WRONG");
        if (failed > 0) System.exit(1);
    }
}
