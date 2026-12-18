import Toybox.Lang;
import Toybox.WatchUi;

// The settings on the watch: every setting of resources/settings/settings.xml, in its order, one
// item each (playbook, reference/settings.md, Every setting is changeable on the watch too).
module SettingsMenu {

    function build() as WatchUi.Menu2 {
        var menu = new WatchUi.Menu2({:title => Rez.Strings.SettingsTitle});
        menu.addItem(new WatchUi.ToggleMenuItem(Rez.Strings.DebugLabel,
            {:enabled => Rez.Strings.On, :disabled => Rez.Strings.Off}, :debug, Settings.debug(), null));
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
        }
    }
}
