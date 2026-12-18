import Toybox.Graphics;
import Toybox.Lang;
import Toybox.WatchUi;

// The placeholder home screen (#16): the app's name and version, centred, and with debug information
// on, the commit it was built from. The trip pages replace it (#25).
class HomeView extends WatchUi.View {

    // From the build's stamp (the Makefile's STAMP), or Unknown in a build make did not stamp.
    private var _version as String;
    private var _commit as String;

    function initialize() {
        View.initialize();
        _version = WatchUi.loadResource(Rez.Strings.AppVersion) as String;
        _commit = WatchUi.loadResource(Rez.Strings.AppCommit) as String;
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_BLACK);
        dc.clear();
        var name = WatchUi.loadResource(Rez.Strings.AppName) as String;
        var lines = Home.lines(name, _version, _commit, Settings.debug());
        var fonts = [Graphics.FONT_MEDIUM, Graphics.FONT_SMALL, Graphics.FONT_XTINY] as Array<Graphics.FontDefinition>;
        var heights = [] as Array<Number>;
        for (var i = 0; i < lines.size(); i++) {
            heights.add(dc.getFontHeight(fonts[i]));
        }
        var tops = Layout.centredTops(dc.getHeight(), heights);
        var x = dc.getWidth() / 2;
        for (var i = 0; i < lines.size(); i++) {
            dc.setColor(i == 0 ? Graphics.COLOR_WHITE : Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x, tops[i], fonts[i], lines[i], Graphics.TEXT_JUSTIFY_CENTER);
        }
    }
}

// MENU (a long press of UP on the epix 2 Pro) opens the settings.
class HomeDelegate extends WatchUi.BehaviorDelegate {

    function initialize() {
        BehaviorDelegate.initialize();
    }

    function onMenu() as Boolean {
        WatchUi.pushView(SettingsMenu.build(), new SettingsDelegate(), WatchUi.SLIDE_UP);
        return true;
    }
}

module Home {

    // The home screen's lines, top to bottom: the name, the version, and with debug information on,
    // the commit. HomeView draws at most three, one font each.
    function lines(name as String, version as String, commit as String, debug as Boolean) as Array<String> {
        var out = [name, version] as Array<String>;
        if (debug) {
            out.add(commit);
        }
        return out;
    }
}
