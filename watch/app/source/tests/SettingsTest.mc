import Toybox.Application;
import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// The settings: the property table, the flag's reading, and the watch's menu.
(:test)
module SettingsTest {

    // The property is declared, as a flag: with none, Properties.getValue fails uncatchably
    // (playbook, reference/settings.md). Its value is not asserted: the simulator keeps the table.
    (:test)
    function debugIsDeclaredAsAFlag(logger as Logger) as Boolean {
        return Properties.getValue(Settings.DEBUG) instanceof Boolean;
    }

    (:test)
    function onlyTrueIsOn(logger as Logger) as Boolean {
        return Settings.isOn(true) && !Settings.isOn(false) && !Settings.isOn(null) && !Settings.isOn(1)
            && !Settings.isOn("true");
    }

    // The menu has every setting of settings.xml, in its order: debug, a toggle showing its value.
    (:test)
    function theMenuHasTheDebugToggle(logger as Logger) as Boolean {
        var menu = SettingsMenu.build();
        var item = menu.getItem(0);
        Test.assertMessage(item instanceof WatchUi.ToggleMenuItem, "item 0 is a toggle");
        Test.assertMessage(menu.getItem(1) == null, "one item");
        var toggle = item as WatchUi.ToggleMenuItem;
        return toggle.getId() == :debug && toggle.isEnabled() == Settings.debug();
    }
}
