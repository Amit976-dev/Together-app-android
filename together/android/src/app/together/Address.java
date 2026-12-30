package app.together;

import android.content.Context;
import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Which Together server this phone uses. */
final class Address {
  private Address() {}

  static String get(Context c) {
    return c.getSharedPreferences("app", Context.MODE_PRIVATE).getString("server", BuildInfo.SERVER);
  }
  static void set(Context c, String s) {
    c.getSharedPreferences("app", Context.MODE_PRIVATE).edit().putString("server", s).apply();
  }
  /** Turns what someone types into scheme://host[:port], or null. Plain http is only for a computer on the same Wi-Fi. */
  static String clean(String typed) {
    String s = typed.trim();
    if (s.isEmpty()) return null;
    if (!s.contains("://")) s = (isLocal(s.split("[:/]")[0]) ? "http://" : "https://") + s;
    Uri u = Uri.parse(s);
    String scheme = u.getScheme(), host = u.getHost();
    if (scheme == null || host == null || host.isEmpty() || u.getUserInfo() != null) return null;
    scheme = scheme.toLowerCase(java.util.Locale.ROOT);
    if (!scheme.equals("https") && !(scheme.equals("http") && isLocal(host))) return null;
    return scheme + "://" + host.toLowerCase(java.util.Locale.ROOT) + (u.getPort() > 0 ? ":" + u.getPort() : "");
  }
  static boolean isLocal(String h) {
    return h.equals("localhost") || h.matches("(127|10)(\\.\\d{1,3}){3}|192\\.168(\\.\\d{1,3}){2}|172\\.(1[6-9]|2\\d|3[01])(\\.\\d{1,3}){2}");
  }
  static boolean same(String server, Uri u) {
    if (server.isEmpty() || u == null || u.getHost() == null) return false;
    Uri s = Uri.parse(server);
    return s.getScheme().equalsIgnoreCase(u.getScheme()) && s.getHost().equalsIgnoreCase(u.getHost()) && port(s) == port(u);
  }
  private static int port(Uri u) { return u.getPort() > 0 ? u.getPort() : "https".equalsIgnoreCase(u.getScheme()) ? 443 : 80; }

  /** Runs off the main thread. */
  static String fetch(String url, String cookie) throws Exception {
    HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
    try {
      h.setConnectTimeout(10000); h.setReadTimeout(10000); h.setInstanceFollowRedirects(false);
      if (cookie != null) h.setRequestProperty("Cookie", cookie);
      if (h.getResponseCode() != 200) return null;
      try (InputStream in = h.getInputStream()) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        for (int n; (n = in.read(b)) > 0 && out.size() < 1000000; ) out.write(b, 0, n);
        return out.toString("UTF-8");
      }
    } finally { h.disconnect(); }
  }
}
