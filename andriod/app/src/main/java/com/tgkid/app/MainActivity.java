package com.tgkid.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String CH_SOUND = "tgkid_msgs_sound";
    private static final String CH_SILENT = "tgkid_msgs_silent";
    private static final String EXTRA_CHAT_ID = "tgkid_chat_id";
    private int notifSeq = 100;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ensureNotifChannels();
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void setIcon(final String key) {
                    runOnUiThread(() -> applyLauncherIcon(key));
                }
            }, "TGKidAndroidIcon");

            getBridge().getWebView().addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void requestPermission() {
                    runOnUiThread(() -> askNotificationPermission());
                }

                @JavascriptInterface
                public void show(final String title, final String body, final String chatId, final boolean sound) {
                    runOnUiThread(() -> showLocalNotification(title, body, chatId, sound));
                }
            }, "TGKidAndroidNotify");
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        dispatchChatIntent(intent);
    }

    private void dispatchChatIntent(Intent intent) {
        if (intent == null) return;
        String chatId = intent.getStringExtra(EXTRA_CHAT_ID);
        if (chatId == null || chatId.isEmpty()) return;
        if (getBridge() != null && getBridge().getWebView() != null) {
            String js = "window.__tgkidOpenChat && window.__tgkidOpenChat(" + JSONObject.quote(chatId) + ");";
            getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
        }
    }

    private void ensureNotifChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        if (nm.getNotificationChannel(CH_SOUND) == null) {
            NotificationChannel ch = new NotificationChannel(CH_SOUND, "Messages (Sound)", NotificationManager.IMPORTANCE_HIGH);
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_SILENT) == null) {
            NotificationChannel ch = new NotificationChannel(CH_SILENT, "Messages (Silent)", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setSound(null, null);
            ch.enableVibration(false);
            nm.createNotificationChannel(ch);
        }
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, 901);
            }
        }
    }

    private void showLocalNotification(String title, String body, String chatId, boolean sound) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            ensureNotifChannels();

            Intent tapIntent = new Intent(this, MainActivity.class);
            tapIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            if (chatId != null && !chatId.isEmpty()) tapIntent.putExtra(EXTRA_CHAT_ID, chatId);
            int pFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
            int reqId = (chatId != null && !chatId.isEmpty()) ? chatId.hashCode() : (notifSeq++);
            PendingIntent pi = PendingIntent.getActivity(this, reqId, tapIntent, pFlags);

            Notification.Builder b = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                ? new Notification.Builder(this, sound ? CH_SOUND : CH_SILENT)
                : new Notification.Builder(this);
            b.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title != null && !title.isEmpty() ? title : "TG-KID")
                .setContentText(body != null && !body.isEmpty() ? body : "New message")
                .setAutoCancel(true)
                .setContentIntent(pi);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O && sound) {
                b.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
            }
            nm.notify(reqId, b.build());
        } catch (Throwable ignored) {}
    }

    private void applyLauncherIcon(String key) {
        try {
            boolean useAlt = "icon".equals(key);
            PackageManager pm = getApplicationContext().getPackageManager();
            String pkg = getApplicationContext().getPackageName();
            ComponentName logoComp = new ComponentName(pkg, pkg + ".MainActivityLogo");
            ComponentName altComp = new ComponentName(pkg, pkg + ".MainActivityIcon");
            int logoState = useAlt
                ? PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                : PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
            int altState = useAlt
                ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                : PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
            if (pm.getComponentEnabledSetting(logoComp) != logoState) {
                pm.setComponentEnabledSetting(logoComp, logoState, PackageManager.DONT_KILL_APP);
            }
            if (pm.getComponentEnabledSetting(altComp) != altState) {
                pm.setComponentEnabledSetting(altComp, altState, PackageManager.DONT_KILL_APP);
            }
        } catch (Throwable ignored) {}
    }
}
