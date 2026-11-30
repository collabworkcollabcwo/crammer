package com.crammer.app;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;

import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * A minimal secure WebSocket client (RFC 6455) — just enough to read a live text stream.
 * Plain Java with no Android or third-party dependencies, so the app stays tiny and this class
 * can be tested on any computer.
 */
final class MiniWs {
    interface Listener {
        void onText(String text);
    }

    private static final SecureRandom RNG = new SecureRandom();
    private Socket sock;
    private InputStream in;
    private OutputStream out;
    private volatile boolean closed;

    /** Opens the connection and completes the WebSocket handshake. */
    void connect(String host, String path) throws IOException {
        Socket plain = new Socket();
        plain.connect(new InetSocketAddress(host, 443), 10_000);
        SSLSocketFactory f = (SSLSocketFactory) SSLSocketFactory.getDefault();
        SSLSocket ssl = (SSLSocket) f.createSocket(plain, host, 443, true);
        // raw SSL sockets don't check the certificate's host name unless asked to
        SSLParameters p = ssl.getSSLParameters();
        p.setEndpointIdentificationAlgorithm("HTTPS");
        ssl.setSSLParameters(p);
        ssl.setSoTimeout(15_000);
        ssl.startHandshake();
        sock = ssl;
        in = ssl.getInputStream();
        out = ssl.getOutputStream();

        byte[] key = new byte[16];
        RNG.nextBytes(key);
        String req = "GET " + path + " HTTP/1.1\r\n"
                + "Host: " + host + "\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + Base64.getEncoder().encodeToString(key) + "\r\n"
                + "Sec-WebSocket-Version: 13\r\n"
                + "User-Agent: Crammer\r\n\r\n";
        out.write(req.getBytes(StandardCharsets.US_ASCII));
        out.flush();

        // read the response headers, up to the blank line
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int state = 0;
        while (state < 4) {
            int b = in.read();
            if (b < 0) throw new EOFException("closed during handshake");
            head.write(b);
            if (head.size() > 16_384) throw new IOException("handshake too long");
            state = (b == '\r' && (state == 0 || state == 2)) || (b == '\n' && (state == 1 || state == 3)) ? state + 1 : (b == '\r' ? 1 : 0);
        }
        String status = head.toString("US-ASCII").split("\r\n", 2)[0];
        if (!status.contains(" 101")) throw new IOException("not a websocket: " + status);
        // data should arrive every second; a minute of silence means the link is dead
        ssl.setSoTimeout(60_000);
    }

    /** Blocks, delivering each text message, until the connection drops or close() is called. */
    void readLoop(Listener listener) throws IOException {
        ByteArrayOutputStream msg = new ByteArrayOutputStream();
        while (!closed) {
            int b0 = readByte();
            int b1 = readByte();
            boolean fin = (b0 & 0x80) != 0;
            int op = b0 & 0x0f;
            boolean masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7f;
            if (len == 126) len = ((long) readByte() << 8) | readByte();
            else if (len == 127) {
                len = 0;
                for (int i = 0; i < 8; i++) len = (len << 8) | readByte();
            }
            if (len < 0 || len > 4_000_000) throw new IOException("frame too large");
            byte[] mask = masked ? readFully(4) : null;
            byte[] payload = readFully((int) len);
            if (mask != null) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];

            switch (op) {
                case 0x0: // continuation
                case 0x1: // text
                    msg.write(payload, 0, payload.length);
                    if (fin) {
                        listener.onText(new String(msg.toByteArray(), StandardCharsets.UTF_8));
                        msg.reset();
                    }
                    break;
                case 0x9: // ping → pong with the same payload, or the server drops us
                    send(0xA, payload);
                    break;
                case 0x8: // close
                    try {
                        send(0x8, new byte[0]);
                    } catch (IOException ignored) {
                        // already going away
                    }
                    throw new EOFException("server closed the stream");
                default: // pong / binary: nothing to do
                    break;
            }
        }
    }

    /** Client frames must be masked. */
    private synchronized void send(int op, byte[] payload) throws IOException {
        ByteArrayOutputStream f = new ByteArrayOutputStream();
        f.write(0x80 | op);
        int n = payload.length;
        if (n < 126) f.write(0x80 | n);
        else {
            f.write(0x80 | 126);
            f.write((n >> 8) & 0xff);
            f.write(n & 0xff);
        }
        byte[] mask = new byte[4];
        RNG.nextBytes(mask);
        f.write(mask, 0, 4);
        for (int i = 0; i < n; i++) f.write(payload[i] ^ mask[i & 3]);
        out.write(f.toByteArray());
        out.flush();
    }

    private int readByte() throws IOException {
        int b = in.read();
        if (b < 0) throw new EOFException("stream ended");
        return b;
    }

    private byte[] readFully(int n) throws IOException {
        byte[] buf = new byte[n];
        int off = 0;
        while (off < n) {
            int r = in.read(buf, off, n - off);
            if (r < 0) throw new EOFException("stream ended");
            off += r;
        }
        return buf;
    }

    /**
     * Unblocks readLoop(). Closing a secure socket sends a goodbye over the network, and Android
     * forbids network work on the main thread — so call this from a background thread.
     */
    void close() {
        closed = true;
        try {
            if (sock != null) sock.close();
        } catch (IOException | RuntimeException ignored) {
            // closing anyway
        }
    }
}
