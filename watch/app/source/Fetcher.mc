import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.Timer;
import Toybox.WatchUi;

// The Session's timer and requests, while the app is open (in 0.1.0 it has no background service):
// one timer, re-armed at each wake for Session.wake, and one request at a time through Garmin Connect,
// or Wi-Fi on a watch that has it. At each wake it reads connectionAvailable, which costs no request,
// sends what the session says is due, and redraws the screen, so that "Offline" and the data's age
// keep up. Only in builds with the phone link (Link.mc).
(:phone)
class Fetcher {

    var session as Session;
    private var _timer as Timer.Timer;
    // The backend's address, from the build (the Makefile's BACKEND_URL, resources/strings' Backend).
    private var _backend as String;

    function initialize() {
        var shelf = new Shelf();
        shelf.log = true;
        session = Store.load(Time.now().value(), shelf);
        _timer = new Timer.Timer();
        _backend = WatchUi.loadResource(Rez.Strings.Backend) as String;
    }

    function start() as Void {
        onWake();
    }

    // Closing the app stops its requests: one in flight is cancelled, and its answer, if the system
    // still delivers one, dropped.
    function stop() as Void {
        session.stop();
        _timer.stop();
        Communications.cancelAllRequests();
        Store.save(session);
    }

    function onWake() as Void {
        if (session.stopped) {
            return;
        }
        var now = Time.now().value();
        session.expire(now);
        var connected = System.getDeviceSettings().connectionAvailable;
        var kind = session.request(now, connected);
        if (session.abandoned) {
            // The watchdog gave up on a request that never answered: cancel it; its number drops its
            // answer, should one come.
            session.abandoned = false;
            System.println(now + " abandoned");
            Communications.cancelAllRequests();
        }
        if (kind != Session.NONE) {
            System.println(now + " send " + kind);
            send(kind);
        }
        _timer.stop();
        _timer.start(method(:onWake), session.wake(now) * 1000, false);
        WatchUi.requestUpdate();
    }

    // The callback of every request: there is never more than one in flight. data is the body parsed
    // from JSON, or null; the backend's errors carry a body too, but the status alone is acted on.
    // context is the request's number (Session.seq), so a late answer to an earlier request is dropped.
    function onAnswer(code as Number, data as Dictionary or String or Null, context as Object) as Void {
        if (session.stopped) {
            return;
        }
        var now = Time.now().value();
        // The device log (GARMIN/Apps/LOGS/Jazda.TXT, when make sideload has created it): the time, the
        // code, the status (Session's enum), the seconds to the next request, and the pairing code the
        // screen shows; never a token, a claim secret or the trip. A late answer dropped is logged as such.
        // The trip store's writes log themselves (Shelf), and a write that did not complete its code.
        if (!session.answerTo(context as Number, code, data, now)) {
            System.println(now + " drop " + code);
            return;
        }
        var shown = session.shown(now);
        var st = session.store;
        var fault = st != null ? st.fault : null;
        System.println(now + " answer " + code + " status " + session.status(now) + " next " + (session.due - now)
            + (shown != null ? " code " + shown : "") + (fault != null ? " stored " + fault.get("code") : ""));
        Store.save(session);
        onWake();
    }

    private function send(kind as Number) as Void {
        var url;
        var params = null as Dictionary<Object, Object>?;
        var headers;
        var verb;
        if (kind == Session.TRIP) {
            url = _backend + "/api/trips/active";
            verb = Communications.HTTP_REQUEST_METHOD_GET;
            headers = {"Authorization" => "Bearer " + (session.token as String)};
        } else {
            // The body is params as JSON.
            verb = Communications.HTTP_REQUEST_METHOD_POST;
            headers = {"Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON};
            if (kind == Session.CLAIM) {
                url = _backend + "/api/pairings/claim";
                params = {"claimSecret" => session.claimSecret as String} as Dictionary<Object, Object>;
            } else {
                url = _backend + "/api/pairings";
                params = {"kind" => "watch-app"} as Dictionary<Object, Object>;
            }
        }
        Communications.makeWebRequest(url, params, {
            :method => verb,
            :headers => headers,
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON,
            :context => session.seq
        }, method(:onAnswer));
    }
}
