package app.together;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends Activity {
  static volatile boolean visible;
  private static final int MEDIA = 1, FILES = 2, NOTES = 3;
  private FrameLayout root;
  private WebView web;
  private View film;                                   // the page's full-screen view, while there is one
  private WebChromeClient.CustomViewCallback filmDone;
  private PermissionRequest asking;
  private ValueCallback<Uri[]> choosing;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    root = new FrameLayout(this);
    root.setBackgroundColor(Color.rgb(19, 17, 24));
    // Keep clear of the status bar, camera cut-out and keyboard, except while a film fills the screen.
    root.setOnApplyWindowInsetsListener((v, in) -> {
      if (film != null) v.setPadding(0, 0, 0, 0);
      else if (Build.VERSION.SDK_INT >= 30) {
        Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
        v.setPadding(i.left, i.top, i.right, i.bottom);
      } else v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
      return in.consumeSystemWindowInsets();
    });
    if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
    setContentView(root);
    if (Address.get(this).isEmpty()) askAddress(null); else openWeb(path(getIntent()));
  }
  private static String path(Intent i) {
    String room = i == null ? null : i.getStringExtra("room");
    return room != null && room.matches("[A-Z0-9]{6}") ? "/room/" + room : "/";
  }
  @Override protected void onNewIntent(Intent i) {
    super.onNewIntent(i);
    if (web != null && !path(i).equals("/")) web.loadUrl(Address.get(this) + path(i));
  }
  @Override protected void onStart() { super.onStart(); visible = true; }
  @Override protected void onStop() { super.onStop(); visible = false; CookieManager.getInstance().flush(); }
  @Override protected void onDestroy() { dropWeb(); super.onDestroy(); }

  /* ---- Choosing the server ---- */
  private void askAddress(String problem) {
    dropWeb();
    int gap = Math.round(24 * getResources().getDisplayMetrics().density);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(gap, gap * 3, gap, gap);
    TextView title = new TextView(this), hint = new TextView(this);
    title.setText("Where is your Together?");
    title.setTextSize(28); title.setTextColor(Color.WHITE);
    hint.setText(problem != null ? problem : "Enter the web address of your Together server. Both of you use the same one.");
    hint.setTextSize(16); hint.setTextColor(problem != null ? Color.rgb(255, 143, 143) : Color.rgb(168, 159, 180));
    hint.setPadding(0, gap / 2, 0, gap / 2);
    EditText field = new EditText(this);
    field.setHint("watch.example.com"); field.setSingleLine(true);
    field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    field.setText(Address.get(this));
    Button go = new Button(this);
    go.setText("Connect"); go.setAllCaps(false);
    go.setOnClickListener(v -> {
      String typed = Address.clean(field.getText().toString());
      if (typed == null) { hint.setText("Type a full address, like watch.example.com. It must use https unless it's a computer on your own Wi-Fi."); return; }
      go.setEnabled(false); go.setText("Connecting…");
      new Thread(() -> {
        boolean ok;
        try { String r = Address.fetch(typed + "/health", null); ok = r != null && r.contains("\"ok\":true"); } catch (Exception e) { ok = false; }
        boolean found = ok;
        runOnUiThread(() -> {
          if (isFinishing() || isDestroyed()) return;
          go.setEnabled(true); go.setText("Connect");
          if (!found) { hint.setText("Together didn't answer at " + typed + ". Check the address and that the server is running."); return; }
          Address.set(this, typed);
          openWeb("/");
        });
      }).start();
    });
    box.addView(title); box.addView(hint); box.addView(field); box.addView(go);
    root.removeAllViews();
    root.addView(box);
  }

  /* ---- The app itself ---- */
  private void openWeb(String path) {
    dropWeb();
    root.removeAllViews();
    String server = Address.get(this);
    web = new WebView(this);
    web.setBackgroundColor(Color.rgb(19, 17, 24));
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);      // so the partner's film can start by itself
    s.setAllowFileAccess(false); s.setAllowContentAccess(false);
    s.setTextZoom(100);
    s.setUserAgentString(s.getUserAgentString() + " TogetherApp/" + BuildInfo.VERSION);
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        if (!r.isForMainFrame() || Address.same(server, r.getUrl())) return false;
        String scheme = r.getUrl().getScheme();
        if ("https".equals(scheme) || "http".equals(scheme)) try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (ActivityNotFoundException ignored) {}
        return true;
      }
      @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
        // Stay awake in a room, and only there.
        String p = Uri.parse(url).getPath();
        if (p != null && p.startsWith("/room/")) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      }
      @Override public void onPageFinished(WebView v, String url) {
        if (Address.same(server, Uri.parse(url))) { InviteCheck.schedule(MainActivity.this); askForNotifications(); }
      }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (r.isForMainFrame()) v.post(() -> { if (v == web) askAddress("Can't reach " + server + ". Check your connection, then press Connect."); });
      }
      @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
        if (v == web) openWeb("/"); // the system reclaimed memory: start the page again instead of crashing
        return true;
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public void onPermissionRequest(PermissionRequest r) { runOnUiThread(() -> media(server, r)); }
      @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (asking == r) asking = null; }
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
        if (choosing != null) choosing.onReceiveValue(null);
        choosing = done;
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        List<String> types = new ArrayList<>();
        for (String t : p.getAcceptTypes()) if (t.contains("/")) types.add(t);
        if (types.size() == 1) i.setType(types.get(0));
        try { startActivityForResult(i, FILES); } catch (ActivityNotFoundException e) { choosing = null; return false; }
        return true;
      }
      @Override public void onShowCustomView(View view, CustomViewCallback done) {
        if (film != null) { done.onCustomViewHidden(); return; }
        film = view; filmDone = done;
        root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.setVisibility(View.GONE);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        bars(false);
      }
      @Override public void onHideCustomView() { endFilm(); }
    });
    root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    web.loadUrl(server + path);
  }
  private void dropWeb() {
    endFilm();
    if (choosing != null) { choosing.onReceiveValue(null); choosing = null; }
    asking = null;
    if (web == null) return;
    WebView w = web;
    web = null;
    root.removeView(w);
    w.destroy();
  }
  private void endFilm() {
    if (film == null) return;
    root.removeView(film);
    film = null;
    filmDone.onCustomViewHidden(); filmDone = null;
    if (web != null) web.setVisibility(View.VISIBLE);
    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    bars(true);
  }
  @SuppressWarnings("deprecation")
  private void bars(boolean show) {
    if (Build.VERSION.SDK_INT >= 30) {
      WindowInsetsController c = getWindow().getInsetsController();
      if (c != null) {
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (show) c.show(WindowInsets.Type.systemBars()); else c.hide(WindowInsets.Type.systemBars());
      }
    } else getWindow().getDecorView().setSystemUiVisibility(show ? 0 : View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    root.requestApplyInsets();
  }

  /* ---- Camera, microphone, files, notifications ---- */
  private static String needs(String resource) {
    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
    return null;
  }
  private boolean has(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }
  /** Only our own server may use the camera or microphone, and only once the person has allowed Android's prompt. */
  private void media(String server, PermissionRequest r) {
    if (!Address.same(server, r.getOrigin())) { r.deny(); return; }
    List<String> missing = new ArrayList<>();
    for (String x : r.getResources()) { String p = needs(x); if (p != null && !has(p)) missing.add(p); }
    if (missing.isEmpty()) { grant(r); return; }
    if (asking != null) asking.deny();
    asking = r;
    requestPermissions(missing.toArray(new String[0]), MEDIA);
  }
  private void grant(PermissionRequest r) {
    List<String> ok = new ArrayList<>();
    for (String x : r.getResources()) { String p = needs(x); if (p != null && has(p)) ok.add(x); }
    if (ok.isEmpty()) r.deny(); else r.grant(ok.toArray(new String[0]));
  }
  private void askForNotifications() {
    if (Build.VERSION.SDK_INT < 33 || has(Manifest.permission.POST_NOTIFICATIONS) || web == null) return;
    // Wait until they're logged in, and ask once.
    if (!getPreferences(MODE_PRIVATE).getBoolean("asked", false) && String.valueOf(CookieManager.getInstance().getCookie(Address.get(this))).contains("sid=")) {
      getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
      requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTES);
    }
  }
  @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
    super.onRequestPermissionsResult(code, permissions, results);
    if (code != MEDIA || asking == null) return;
    PermissionRequest r = asking;
    asking = null;
    grant(r);
  }
  @Override protected void onActivityResult(int code, int result, Intent data) {
    super.onActivityResult(code, result, data);
    if (code != FILES || choosing == null) return;
    choosing.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
    choosing = null;
  }

  @SuppressWarnings("deprecation")
  @Override public void onBackPressed() {
    if (film != null) endFilm();
    else if (web != null && web.canGoBack()) web.goBack();
    else if (web != null) new AlertDialog.Builder(this).setTitle("Close Together?").setPositiveButton("Close", (d, w) -> finish()).setNeutralButton("Change server", (d, w) -> askAddress(null)).setNegativeButton("Stay", null).show();
    else super.onBackPressed();
  }
}
