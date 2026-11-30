"""Writes the widget layouts and small resource files. Run: python3 gen_res.py"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(HERE, 'res')
NS = 'xmlns:android="http://schemas.android.com/apk/res/android"'

# sample values shown in the launcher's widget picker before any real data
SAMPLE = [('BTC', '58,912.7', '▲ 1.24%', 'cell_up', '#16C784'), ('ETH', '1,639.16', '▼ 0.82%', 'cell_down', '#EA3943'),
          ('SOL', '71.020', '▲ 2.10%', 'cell_up', '#16C784'), ('DOGE', '0.05816', '▼ 0.35%', 'cell_down', '#EA3943')]


def cell(i, width, height):
    sym, px, pct, bg, color = SAMPLE[i - 1]
    return f'''
        <LinearLayout
            android:id="@+id/cell{i}"
            android:layout_width="{width}"
            android:layout_height="{height}"
            android:layout_weight="1"
            android:layout_margin="2dp"
            android:background="@drawable/{bg}"
            android:gravity="center_vertical"
            android:orientation="vertical"
            android:paddingStart="9dp"
            android:paddingEnd="9dp">

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:gravity="center_vertical"
                android:orientation="horizontal">

                <TextView
                    android:id="@+id/sym{i}"
                    android:layout_width="0dp"
                    android:layout_height="wrap_content"
                    android:layout_weight="1"
                    android:ellipsize="end"
                    android:includeFontPadding="false"
                    android:maxLines="1"
                    android:text="{sym}"
                    android:textColor="#EEF2F7"
                    android:textSize="13sp"
                    android:textStyle="bold" />

                <TextView
                    android:id="@+id/pct{i}"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:includeFontPadding="false"
                    android:maxLines="1"
                    android:text="{pct}"
                    android:textColor="{color}"
                    android:textSize="11sp"
                    android:textStyle="bold" />
            </LinearLayout>

            <TextView
                android:id="@+id/px{i}"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:layout_marginTop="1dp"
                android:fontFamily="sans-serif-condensed"
                android:includeFontPadding="false"
                android:maxLines="1"
                android:text="{px}"
                android:textColor="#FFFFFF"
                android:textSize="22sp"
                android:textStyle="bold" />
        </LinearLayout>'''


def root(body):
    return f'''<?xml version="1.0" encoding="utf-8"?>
<LinearLayout {NS}
    android:id="@android:id/background"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:orientation="vertical"
    android:padding="6dp">
{body}

    <TextView
        android:id="@+id/empty"
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_weight="1"
        android:gravity="center"
        android:text="@string/widget_empty"
        android:textColor="#FFA028"
        android:textSize="14sp"
        android:textStyle="bold"
        android:visibility="gone" />

    <Chronometer
        android:id="@+id/foot"
        android:layout_width="match_parent"
        android:layout_height="14dp"
        android:gravity="center_vertical|end"
        android:includeFontPadding="false"
        android:paddingEnd="7dp"
        android:textColor="#16C784"
        android:textSize="9sp" />
</LinearLayout>
'''


def group(orientation, inner, id_attr='', weight=True):
    w = '\n        android:layout_weight="1"' if weight else ''
    return f'''
    <LinearLayout{id_attr}
        android:layout_width="match_parent"
        android:layout_height="0dp"{w}
        android:orientation="{orientation}">{inner}
    </LinearLayout>'''


BODY_ID = '\n        android:id="@+id/body"'
layouts = {
    # side by side
    'widget_wide.xml': root(group('horizontal', ''.join(cell(i, '0dp', 'match_parent') for i in range(1, 5)), BODY_ID)),
    # stacked
    'widget_tall.xml': root(group('vertical', ''.join(cell(i, 'match_parent', '0dp') for i in range(1, 5)), BODY_ID)),
    # 2 x 2 (with three coins the third takes the whole second row)
    'widget_grid.xml': root(group('vertical',
                                  group('horizontal', cell(1, '0dp', 'match_parent') + cell(2, '0dp', 'match_parent')).replace('\n    ', '\n        ')
                                  + group('horizontal', cell(3, '0dp', 'match_parent') + cell(4, '0dp', 'match_parent')).replace('\n    ', '\n        '),
                                  BODY_ID)),
}


def shape(fill, stroke, radius):
    return f'''<?xml version="1.0" encoding="utf-8"?>
<shape {NS} android:shape="rectangle">
    <solid android:color="{fill}" />
    <corners android:radius="{radius}dp" />
    <stroke android:width="1dp" android:color="{stroke}" />
</shape>
'''


files = {
    **{f'layout/{k}': v for k, v in layouts.items()},
    'drawable/widget_bg.xml': shape('#F20B0D10', '#FF232A33', 24),
    'drawable/cell_up.xml': shape('#2416C784', '#5516C784', 16),
    'drawable/cell_down.xml': shape('#24EA3943', '#55EA3943', 16),
    'drawable/cell_flat.xml': shape('#FF12161C', '#FF232A33', 16),
    # notification icon: three candles, white on transparent (Android tints it)
    'drawable/ic_stat.xml': f'''<?xml version="1.0" encoding="utf-8"?>
<vector {NS}
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:pathData="M5,9h3v8h-3z M6,6h1v3h-1z M6,17h1v2h-1z M10.5,6h3v7h-3z M11.5,3h1v3h-1z M11.5,13h1v3h-1z M16,10h3v8h-3z M17,7h1v3h-1z M17,18h1v2h-1z" />
</vector>
''',
    'values/strings.xml': '''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Crammer</string>
    <string name="widget_name">Crammer prices</string>
    <string name="widget_desc">Live prices for up to 4 coins, updated every second. Resize it any way you like.</string>
    <string name="widget_empty">Tap to choose your coins</string>
</resources>
''',
    'values/colors.xml': '''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_bg">#0B0D10</color>
</resources>
''',
    'mipmap-anydpi-v26/ic_launcher.xml': f'''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon {NS}>
    <background android:drawable="@color/ic_bg" />
    <foreground android:drawable="@mipmap/ic_launcher_fg" />
</adaptive-icon>
''',
    'xml/price_widget_info.xml': f'''<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider {NS}
    android:configure="com.crammer.app.WidgetConfigActivity"
    android:description="@string/widget_desc"
    android:initialLayout="@layout/widget_grid"
    android:minWidth="130dp"
    android:minHeight="110dp"
    android:minResizeWidth="110dp"
    android:minResizeHeight="48dp"
    android:previewLayout="@layout/widget_grid"
    android:resizeMode="horizontal|vertical"
    android:targetCellWidth="3"
    android:targetCellHeight="2"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen"
    android:widgetFeatures="reconfigurable" />
''',
}

for rel, content in files.items():
    path = os.path.join(RES, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        f.write(content)
print('wrote', len(files), 'resource files')
