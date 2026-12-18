import Toybox.Lang;
import Toybox.WatchUi;

// The settings on the watch: every setting of resources/settings/settings.xml, in its order, one
// item each (playbook, reference/settings.md, Every setting is changeable on the watch too). With Debug
// info on when the menu opens, one action after them: the storage probe (Probe).
module SettingsMenu {

    function build() as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({:title => Rez.Strings.SettingsTitle});
        menu.addItem(new WatchUi.ToggleMenuItem(Rez.Strings.DebugLabel,
            {:enabled => Rez.Strings.On, :disabled => Rez.Strings.Off}, :debug, Settings.debug(), null));
        if (Settings.debug()) {
            menu.addItem(new WatchUi.MenuItem(Rez.Strings.ProbeLabel, null, :probe, null));
        }
        return menu;
    }
}

// A toggle has flipped by the time onSelect is called: its state is the new value.
class SettingsDelegate extends WatchUi.Menu2InputDelegate {

    function initialize() {
        Menu2InputDelegate.initialize();
    }

    function onSelect(item as WatchUi.MenuItem) as Void {
        if (item instanceof WatchUi.ToggleMenuItem && item.getId() == :debug) {
            Settings.setDebug(item.isEnabled());
            WatchUi.requestUpdate();
        } else if (item.getId() == :probe) {
            WatchUi.pushView(new ProbeView(Probe.run()), null, WatchUi.SLIDE_LEFT);
        }
    }
}
