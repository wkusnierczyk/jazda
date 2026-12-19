import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

// The watch app (#16): it pairs with the backend and fetches the active trip while open (#24, Link and
// Fetcher), keeps it (#26, TripStore), and shows it on the trip pages (#25, HomeView). Its one setting, debug
// information, is changed on the watch from the menu the MENU button opens (HomeDelegate.onMenu), and
// on the phone.
class JazdaApp extends Application.AppBase {

    function initialize() {
        AppBase.initialize();
    }

    // The test runner starts and stops the app around every test: Link's (:phone) functions are not
    // in that build (test.jungle).
    function onStart(state as Dictionary?) as Void {
        Link.start();
    }

    function onStop(state as Dictionary?) as Void {
        Link.stop();
    }

    function getInitialView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] {
        var view = new HomeView();
        return [view, new HomeDelegate(view)];
    }

    // The SDK calls this for a watch face's or a data field's settings; a device app offers its
    // settings itself (HomeDelegate.onMenu). Given all the same, so the settings are there wherever
    // the system offers them.
    function getSettingsView() as [WatchUi.Views] or [WatchUi.Views, WatchUi.InputDelegates] or Null {
        return [SettingsMenu.build(), new SettingsDelegate()];
    }

    // A setting changed on the phone while the app runs.
    function onSettingsChanged() as Void {
        WatchUi.requestUpdate();
    }
}
