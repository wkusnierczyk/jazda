import Toybox.Lang;
import Toybox.Test;
import Toybox.WatchUi;

// The home screen's lines, and the stamp make writes before every build.
(:test)
module HomeTest {

    (:test)
    function theNameAndTheVersion(logger as Logger) as Boolean {
        var l = Home.lines("Jazda", "1.2.3", "0123abc", false);
        return l.size() == 2 && l[0].equals("Jazda") && l[1].equals("1.2.3");
    }

    (:test)
    function debugAddsTheCommit(logger as Logger) as Boolean {
        var l = Home.lines("Jazda", "1.2.3", "0123abc-dirty", true);
        return l.size() == 3 && l[2].equals("0123abc-dirty");
    }

    // The stamp reached this build: make writes the manifest's version and the commit into
    // resources-stamp, over the Unknown fallbacks. Its shape only, not its value.
    (:test)
    function theVersionIsStamped(logger as Logger) as Boolean {
        var v = WatchUi.loadResource(Rez.Strings.AppVersion) as String;
        Test.assertMessage(isVersion(v), "AppVersion is \"" + v + "\", not MAJOR.MINOR.PATCH: was the build made with make?");
        return true;
    }

    (:test)
    function theCommitIsStamped(logger as Logger) as Boolean {
        var c = WatchUi.loadResource(Rez.Strings.AppCommit) as String;
        Test.assertMessage(isCommit(c), "AppCommit is \"" + c + "\", not seven hex digits with or without -dirty");
        return true;
    }

    (:test)
    function theShapeChecksRefuseWhatTheyShould(logger as Logger) as Boolean {
        var good = ["0.0.0", "1.2.3", "10.0.100"];
        var bad = ["", "Unknown", "1.2", "1.2.3.4", "01.2.3", "1..3", "1.2.x", "-1.2.3"];
        for (var i = 0; i < good.size(); i++) {
            Test.assertMessage(isVersion(good[i]), good[i]);
        }
        for (var i = 0; i < bad.size(); i++) {
            Test.assertMessage(!isVersion(bad[i]), bad[i]);
        }
        var commits = ["0123abc", "deadbee-dirty"];
        var notCommits = ["Unknown", "0123ab", "0123abcd", "0123ABC", "0123abc-", "0123abc-clean"];
        for (var i = 0; i < commits.size(); i++) {
            Test.assertMessage(isCommit(commits[i]), commits[i]);
        }
        for (var i = 0; i < notCommits.size(); i++) {
            Test.assertMessage(!isCommit(notCommits[i]), notCommits[i]);
        }
        return true;
    }

    // MAJOR.MINOR.PATCH, each a number with no leading zero.
    function isVersion(s as String) as Boolean {
        var parts = 0;
        var digits = 0;
        var lead = false;
        var cs = s.toCharArray();
        for (var i = 0; i < cs.size(); i++) {
            var c = cs[i];
            if (c == '.') {
                if (digits == 0) {
                    return false;
                }
                parts++;
                digits = 0;
            } else if (c >= '0' && c <= '9') {
                if (digits == 1 && lead) {
                    return false;
                }
                lead = digits == 0 && c == '0';
                digits++;
            } else {
                return false;
            }
        }
        return parts == 2 && digits > 0;
    }

    // Seven lower-case hex digits, then -dirty or nothing.
    function isCommit(s as String) as Boolean {
        var n = s.length();
        var tail = s.substring(7, n);
        var head = s.substring(0, 7);
        if (head == null || !(n == 7 || (n == 13 && "-dirty".equals(tail)))) {
            return false;
        }
        var cs = head.toCharArray();
        for (var i = 0; i < cs.size(); i++) {
            var c = cs[i];
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
                return false;
            }
        }
        return true;
    }
}
