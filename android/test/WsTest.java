package com.crammer.app;

/** Desktop check of the live stream: connect to Binance and print what arrives for a few seconds. */
public class WsTest {
    public static void main(String[] args) throws Exception {
        final MiniWs ws = new MiniWs();
        final long start = System.currentTimeMillis();
        final int[] count = {0};
        ws.connect("fstream.binance.com", "/market/stream?streams=btcusdt@miniTicker/ethusdt@miniTicker/solusdt@miniTicker/dogeusdt@miniTicker");
        System.out.println("connected in " + (System.currentTimeMillis() - start) + " ms");
        new Thread(() -> {
            try {
                Thread.sleep(6000);
            } catch (InterruptedException ignored) {
                // exit
            }
            ws.close();
        }).start();
        try {
            ws.readLoop(text -> {
                count[0]++;
                if (count[0] <= 4) System.out.println(text.length() > 170 ? text.substring(0, 170) + "…" : text);
            });
        } catch (Exception e) {
            System.out.println("ended: " + e.getClass().getSimpleName());
        }
        System.out.println("messages in 6s: " + count[0]);
    }
}
