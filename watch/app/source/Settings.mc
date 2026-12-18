import Toybox.Application;
import Toybox.Lang;

// The app's settings, read and written as properties (resources/properties/properties.xml), which
// the phone and the watch's menu share. A property set on the watch is saved when the app stops
// (playbook, reference/settings.md).
module Settings {

    const DEBUG = "debug";

    // Debug information on the screen: the build's commit under the version.
    function debug() as Boolean {
        return isOn(Properties.getValue(DEBUG));
    }

    function setDebug(on as Boolean) as Void {
        Properties.setValue(DEBUG, on);
    }

    // A flag's value: anything but true reads as off, such as a value a table of an older schema
    // left.
    function isOn(value as Properties.ValueType or Null) as Boolean {
        return value instanceof Boolean && value;
    }
}
