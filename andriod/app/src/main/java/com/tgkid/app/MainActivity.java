package com.tgkid.app;

import android.content.ComponentName;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void setIcon(final String key) {
                    runOnUiThread(() -> applyLauncherIcon(key));
                }
            }, "TGKidAndroidIcon");
        }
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
