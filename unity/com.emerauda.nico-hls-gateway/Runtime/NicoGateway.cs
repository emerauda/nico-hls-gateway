using TMPro;
using UdonSharp;
using UnityEngine;
using UnityEngine.UI;
using VRC.SDK3.Components;
using VRC.SDK3.Image;
using VRC.SDK3.StringLoading;
using VRC.SDKBase;
using VRC.Udon;
using VRC.Udon.Common.Interfaces;

namespace NicoHlsGateway
{
    /// <summary>
    /// Somebody puts the address of a video of Niconico into the address field of a video player. This part takes it out before the player gets
    /// it, asks the gateway for an address that VRChat can play, puts that one into the same field, and sends the player's own events again.
    /// Everything else stays the player's: who may do it, the queue, and what the others in the instance see and hear.
    ///
    /// A world cannot put an address together while it runs. So the number of the video is told in two halves, with addresses that are in the
    /// world from the start (the gateway's docs/world.md):
    ///   uppers[number / 10000]   loaded as a picture (VRChat loads one text and one picture in 5 s: this way neither has to wait),
    ///   lowers[number % 10000]   loaded as a text; the answer says at which of
    ///   places[...]              the video can be played. They are the same for everybody, so everybody sees the same.
    ///
    /// It only works for the person who has put the address in. Nothing is synchronized, and the files of the players stay as they are: while the
    /// world is built (and when the play mode begins), Editor/NicoGatewayBuild.cs looks for the fields, puts one of the events _Enter0 ... before
    /// the player's own, and fills in everything that is hidden here. Should this part ever stop working, the players go on as without it.
    /// </summary>
    [AddComponentMenu("Nico HLS Gateway/Nico HLS Gateway")]
    [DisallowMultipleComponent]
    [UdonBehaviourSyncMode(BehaviourSyncMode.None)]
    public class NicoGateway : UdonSharpBehaviour
    {
        // ---- what the author of the world can set; used while the world is built --------------------------------
        public string address = "https://play.emerauda.com/w/open";
        public VRCUrlInputField[] without;
        public VRCUrlInputField[] more;

        // ---- filled in while the world is built ------------------------------------------------------------------
        [HideInInspector] public VRCUrl[] uppers;
        [HideInInspector] public VRCUrl[] lowers;
        [HideInInspector] public VRCUrl[] places;

        // One of each for every event _Enter0 ...: where an address can be put into a player
        [HideInInspector] public VRCUrlInputField[] fields;     // the field. None: it is made while the world runs, and this
        [HideInInspector] public string[] fieldNames;           // variable of the owner has it
        [HideInInspector] public UdonBehaviour[] owners;        // the script of the player that gets the events with names here:
        [HideInInspector] public string[] clears;               // after this part has emptied the field (its panel is drawn again),
        [HideInInspector] public string[] before;               // before an address is given to it, so that it goes to the right kind of player:
                                                                // VRChat's "AVPro" plays these addresses, its "Unity" player does not,
        [HideInInspector] public string[] closes;               // and to take the field away again when this part had to bring it back
        [HideInInspector] public UdonBehaviour[] kinds;         // The right kind is on while this script has
        [HideInInspector] public string[] kindNames;            // in this variable
        [HideInInspector] public int[] kindValues;              // this value. None: not known, "before" is always sent
        [HideInInspector] public int[] firsts;                  // the player's own events: from firsts[i] to firsts[i + 1]
        [HideInInspector] public UdonBehaviour[] targets;
        [HideInInspector] public string[] events;
        [HideInInspector] public Toggle[] after;                // and this is switched on after them (in a question that asks for the kind of player)
        [HideInInspector] public bool[] hides;                  // the field is only there while an address can be put in,
        [HideInInspector] public bool[] shuts;                  // and goes away with Enter: to say something there, "before" brings it back
        [HideInInspector] public bool[] tidies;                 // an address that the player has not taken would stay in the field: it is taken out
        [HideInInspector] public VRCUrlInputField[] mains;      // another field of the same panel has the place for words, and tells whether it is locked
        [HideInInspector] public int[] groups;                  // what is put in here takes the place of what was put in where the same number stands.
                                                                // -1: it goes into a list, and takes the place of nothing
        [HideInInspector] public GameObject[] boards;           // the words have a place of their own: what this stands on is switched on for them

        const float PICTURE = 6.5f;             // a picture that takes longer, from its turn on: ask with a text instead
        const float TEXT = 20f;                 // the longest for a text, the wait for its turn included
        const float LONGEST = 45f;              // and for everything
        const float TOLD = 10f;                 // so long a reason stands in the field
        const float LOOK = 0.25f;

        const int OTHER = -1;                   // _Number: nothing of ours,
        const int LONG = -2;                    // a number that is too long for the two halves, or one without letters,
        const int LIVE = -3;                    // a broadcast

        bool ready;
        string home = "";                       // what all addresses of the gateway begin with
        char[] sepLine;
        char[] sepField;
        VRCImageDownloader images;
        float turn = -100f;                     // then the last picture was asked for: one in 5 s
        bool asked;                             // and so was the one that is wanted now

        int step;                               // 0 nothing | 1 upper half, as a picture | 2 as a text | 3 lower half | 4 a reason stands there
        int at;                                 // where it was put in
        int number;                             // of the video
        string kind = "";                       // the letters before it
        int again;                              // so often the gateway did not know the upper half
        float since;                            // when this step began (a picture that has to wait for its turn: when that comes),
        float begun;                            // and the first one
        bool looking;                           // _Look comes
        bool opening;                           // _Open comes
        bool opened;                            // the field was brought back to say something there
        bool giving;                            // the player gets something from this part: what comes from its field now is no news
        int next;                               // _After is for this place
        string found = "";                      // _Number: the letters before it

        bool says;                              // the words in the empty field are ours:
        Text text;                              // where they stand, one of the two,
        TMP_Text mesh;                          // (this class and not TextMeshProUGUI: Udon only knows its sizes through this one)
        GameObject board;                       // and what for, if the field has no place for them
        Vector2 fitted;                         // the size of the field that the board has been made for
        string words = "";                      // what stood there before,
        Color tint;                             // in which colour,
        string now = "";                        // and what this part has put there
        bool fits;                              // ours are made to fit,
        float size, least, most;                // and what the sizes of the letters were before

        void Start()
        {
            sepLine = new char[] { '\n' };
            sepField = new char[] { '|' };
            if (uppers == null || uppers.Length == 0 || lowers == null || lowers.Length != 10000 || places == null || places.Length == 0
                || fields == null || fields.Length == 0)
            {
                Debug.LogWarning("[NicoGateway] no address field was prepared for this object: there is none, or another of these objects has them");
                return;
            }
            images = new VRCImageDownloader();
            home = places[0].Get();
            home = home.Substring(0, home.IndexOf('/', 8) + 1);
            ready = true;
            Debug.Log("[NicoGateway] ready, places for an address: " + fields.Length);
        }

        void OnDisable()
        {
            looking = false;
            opening = false;
            if (step == 0) return;
            _Shut();
            _Quit();
        }

        void OnDestroy()
        {
            if (images != null) images.Dispose();
        }

        // ---- somebody puts something in ------------------------------------------------------------------------
        // One for each place, before all of the player's own events
        public void _Enter0() { _Entered(0); }
        public void _Enter1() { _Entered(1); }
        public void _Enter2() { _Entered(2); }
        public void _Enter3() { _Entered(3); }
        public void _Enter4() { _Entered(4); }
        public void _Enter5() { _Entered(5); }
        public void _Enter6() { _Entered(6); }
        public void _Enter7() { _Entered(7); }
        public void _Enter8() { _Entered(8); }
        public void _Enter9() { _Entered(9); }
        public void _Enter10() { _Entered(10); }
        public void _Enter11() { _Entered(11); }
        public void _Enter12() { _Entered(12); }
        public void _Enter13() { _Entered(13); }
        public void _Enter14() { _Entered(14); }
        public void _Enter15() { _Entered(15); }
        public void _Enter16() { _Entered(16); }
        public void _Enter17() { _Entered(17); }
        public void _Enter18() { _Entered(18); }
        public void _Enter19() { _Entered(19); }
        public void _Enter20() { _Entered(20); }
        public void _Enter21() { _Entered(21); }
        public void _Enter22() { _Entered(22); }
        public void _Enter23() { _Entered(23); }
        public void _Enter24() { _Entered(24); }
        public void _Enter25() { _Entered(25); }
        public void _Enter26() { _Entered(26); }
        public void _Enter27() { _Entered(27); }
        public void _Enter28() { _Entered(28); }
        public void _Enter29() { _Entered(29); }
        public void _Enter30() { _Entered(30); }
        public void _Enter31() { _Entered(31); }

        void _Entered(int i)
        {
            if (giving || !ready || i >= fields.Length || !gameObject.activeInHierarchy) return;
            VRCUrlInputField f = _Field(i);
            if (f == null) return;
            string s = _In(f);
            if (s.Length == 0) return;
            int n = _Number(s);
            // Unity also counts it as Enter when a field goes away with the cursor in it: somebody else has started something
            bool gone = hides[i] && !f.gameObject.activeInHierarchy;
            string why = "";                    // what speaks against it from the start
            if (n == OTHER)
            {
                if (step > 0 && groups[i] >= 0 && groups[i] == groups[at])      // something else for the same player: that is what is wanted now
                {
                    if (i != at) _Close();
                    _Quit();
                }
                if (gone || !s.StartsWith(home) || s.IndexOf(".m3u8") < 0) return;
                if (!_Locked(i, f) && _Playable(i, f)) return;
                why = _Locked(i, f) ? "locked" : "player";
            }
            else if (n < 0) why = n == LIVE ? "live" : "page";
            else if (_Locked(i, f)) why = "locked";
            else if ((before[i].Length == 0 || owners[i] == null) && !_Right(i)) why = "player";        // nothing here can switch it: so there is no need to ask
            f.SetUrl(VRCUrl.Empty);             // the player's own events find nothing in it, and do nothing
            if (clears[i].Length > 0)
            {
                giving = true;
                _Tell(i, clears[i]);
                giving = false;
            }
            if (gone) return;
            float t = Time.realtimeSinceStartup;
            bool same = why.Length == 0 && step > 0 && step < 4 && n == number && found == kind;
            if (i != at)
            {
                _Close();                       // one at a time: the field from before is as it was
                _Say("");
            }
            at = i;
            opened = false;
            if (!same)
            {
                number = n;
                kind = found;
                again = 0;
                begun = t;
            }
            if (shuts[i] && why != "locked")
            {
                opening = true;
                SendCustomEventDelayedFrames(nameof(_Open), 1);     // after the player's own events
            }
            if (!looking)
            {
                looking = true;
                SendCustomEventDelayedSeconds(nameof(_Look), LOOK);
            }
            if (why.Length > 0)
            {
                _Reason(why);
                return;
            }
            _Say(_Two("変換しています…", "Converting…"));
            if (same) return;
            step = 1;
            asked = false;
            _Picture();
        }

        /// <summary>VRChat loads one picture in 5 s, those of all other scripts included. So nothing is asked for before its turn: whoever puts in
        /// one address after the other only has the last one converted</summary>
        void _Picture()
        {
            float t = Time.realtimeSinceStartup;
            since = Mathf.Max(t, turn + 5f);
            if (since > t) return;              // _Look comes again
            turn = t;
            asked = true;
            images.DownloadImage(uppers[number / 10000], null, (IUdonEventReceiver)this, null);
        }

        /// <summary>An address of the gateway that can be played as it is (from its page, or one for a playlist). The player's own events are next:
        /// only the right kind of player has to be on. False = it is not, and this part cannot change that</summary>
        bool _Playable(int i, VRCUrlInputField f)
        {
            if (before[i].Length > 0 && !_Right(i))
            {
                if (owners[i] == null) return false;
                VRCUrl u = f.GetUrl();
                giving = true;
                _Tell(i, before[i]);
                giving = false;
                f.SetUrl(u);                    // (some players empty it then)
            }
            if (kinds[i] != null && !_Right(i)) return false;
            if (after[i] == null) return true;
            next = i;
            SendCustomEventDelayedFrames(nameof(_After), 1);
            return true;
        }

        public void _After()
        {
            if (after[next] != null) after[next].isOn = true;
        }

        /// <summary>The player has closed its panel with Enter: it is opened again for what there is to say</summary>
        public void _Open()
        {
            opening = false;
            if (step == 0 || !shuts[at]) return;
            VRCUrlInputField f = _Field(at);
            if (!_There(f, false) || _Locked(at, f))
            {
                _Quit();
                return;
            }
            giving = true;
            _LetGo(f);
            _Tell(at, before[at]);
            opened = true;
            giving = false;
            if (f.gameObject.activeInHierarchy) return;
            _Close();                           // somebody else has started something in that moment
            _Quit();
        }

        void _Close()
        {
            if (!opened) return;
            opened = false;
            if (!_Mine()) return;
            giving = true;
            _Tell(at, closes[at]);
            giving = false;
        }

        /// <summary>The same, but not under somebody who types: a field that goes away with the cursor in it counts as Enter</summary>
        void _Shut()
        {
            VRCUrlInputField f = _Field(at);
            if (f != null && !f.isFocused && _In(f).Length == 0) _Close();
        }

        /// <summary>Is the field there for the one who has put something in? Not when it is hidden, and not when somebody else has opened its panel
        /// since then, to put in something of his: then it is his, and is neither opened, nor filled, nor closed</summary>
        bool _There(VRCUrlInputField f, bool seen)
        {
            if (f == null || (shuts[at] && !_Mine())) return false;
            return !seen || opening || !hides[at] || f.gameObject.activeInHierarchy;
        }

        /// <summary>An event for the player. A part of it that the world has taken away by now gets none: an error would end this script</summary>
        void _Tell(int i, string what)
        {
            if (owners[i] != null) owners[i].SendCustomEvent(what);
        }

        /// <summary>The panel is not somebody else's by now (and the world is not being left)</summary>
        bool _Mine()
        {
            return owners[at] != null && Utilities.IsValid(Networking.LocalPlayer) && Networking.IsOwner(owners[at].gameObject);
        }

        /// <summary>The player takes nothing from this field now</summary>
        bool _Locked(int i, VRCUrlInputField f)
        {
            return !f.interactable || (mains[i] != null && !mains[i].interactable);
        }

        /// <summary>Four times a second while there is something to do</summary>
        public void _Look()
        {
            looking = false;
            if (step == 0) return;
            float t = Time.realtimeSinceStartup;
            VRCUrlInputField f = _Field(at);
            if (!_There(f, true))
            {
                _Close();                       // it was closed, or somebody else has started something: and when that is over, the field is not
                _Quit();                        // to be there again
                return;
            }
            _Board(f);
            if (step == 4)
            {
                if (t - since > TOLD)
                {
                    _Shut();
                    _Quit();
                    return;
                }
            }
            else if (step == 1 && !asked) _Picture();
            else if (step == 1 && t - since > PICTURE) _Upper();
            else if (t - since > TEXT || t - begun > LONGEST) _Reason("server");
            looking = true;
            SendCustomEventDelayedSeconds(nameof(_Look), LOOK);
        }

        void _Quit()
        {
            step = 0;
            opened = false;
            _Say("");
        }

        VRCUrlInputField _Field(int i)
        {
            VRCUrlInputField f = fields[i];
            if (f != null || fieldNames[i].Length == 0 || owners[i] == null) return f;
            f = (VRCUrlInputField)owners[i].GetProgramVariable(fieldNames[i]);
            fields[i] = f;
            return f;
        }

        string _In(VRCUrlInputField f)
        {
            VRCUrl u = f.GetUrl();
            string s = u == null ? "" : u.Get();
            return s == null ? "" : s;
        }

        /// <summary>Unity keeps a field selected after Enter: when it is there again, the keys for walking would write into it. And when one goes
        /// away with the cursor in it, the player takes that for Enter</summary>
        void _LetGo(VRCUrlInputField f)
        {
            if (!f.interactable) return;
            f.interactable = false;
            f.interactable = true;
        }

        /// <summary>The number of the video in an address of Niconico, or in "sm9" by itself; else OTHER, LONG or LIVE. In found: the letters
        /// before the number</summary>
        int _Number(string s)
        {
            found = "";
            string a = s.Trim().ToLowerInvariant();
            int i = a.IndexOf("://");                   // (the site's button for sharing puts the title before it)
            i = i < 0 ? 0 : i + 3;
            int j = a.IndexOf('/', i);
            string host = j < 0 ? "" : a.Substring(i, j - i);
            if (i > 0 && (host.IndexOf('?') >= 0 || host.IndexOf('#') >= 0)) return OTHER;
            bool alone = j < 0 && i == 0;
            if (alone)
            {
                if (a.Length < 3 || a.Length > 14) return OTHER;
            }
            else if (host == "nico.ms") i = j + 1;
            else if (host == "nicovideo.jp" || host.EndsWith(".nicovideo.jp"))
            {
                if (_At(a, j, "/watch/")) i = j + 7;
                else if (_At(a, j, "/shorts/")) i = j + 8;
                else return OTHER;
            }
            else return OTHER;                          // also one of another site that has one of Niconico in it
            j = i;
            while (j < a.Length && a[j] >= 'a' && a[j] <= 'z') j++;
            int k = j;
            while (k < a.Length && a[k] >= '0' && a[k] <= '9') k++;
            string letters = a.Substring(i, j - i);
            if (k == j || k - j > 12 || (letters.Length != 2 && (alone || letters.Length != 0))) return OTHER;
            if (k < a.Length && (alone || (a[k] >= 'a' && a[k] <= 'z'))) return OTHER;
            if (letters == "lv" || host.StartsWith("live")) return LIVE;
            if (letters.Length > 0 && letters != "sm" && letters != "so" && letters != "nm" && letters != "ss" && letters != "nl") return OTHER;      // a picture ...
            found = letters;
            int n;
            return letters.Length > 0 && k - j < 10 && int.TryParse(a.Substring(j, k - j), out n) && n / 10000 < uppers.Length ? n : LONG;
        }

        bool _At(string s, int i, string what)
        {
            return i + what.Length <= s.Length && s.Substring(i, what.Length) == what;
        }

        // ---- the questions -------------------------------------------------------------------------------------
        public override void OnImageLoadSuccess(IVRCImageDownload result)
        {
            bool mine = _Awaited(result);
            result.Dispose();                           // a few grey dots: that it was asked for is all that counts
            if (mine) _Lower();
        }

        public override void OnImageLoadError(IVRCImageDownload result)
        {
            if (!_Awaited(result)) return;
            if (result.Error == VRCImageDownloadError.AccessDenied) _Reason("untrusted");
            else _Upper();
        }

        /// <summary>Also the one of the video before, if that has the same upper half: the gateway knows it then, and nobody has to wait for his turn</summary>
        bool _Awaited(IVRCImageDownload d)
        {
            return step == 1 && d.Url != null && d.Url.Get() == uppers[number / 10000].Get();
        }

        void _Upper()
        {
            step = 2;
            since = Time.realtimeSinceStartup;
            VRCStringDownloader.LoadUrl(uppers[number / 10000], (IUdonEventReceiver)this);
        }

        void _Lower()
        {
            step = 3;
            since = Time.realtimeSinceStartup;
            VRCStringDownloader.LoadUrl(lowers[number % 10000], (IUdonEventReceiver)this);
        }

        string _Of(IVRCStringDownload d)
        {
            return d.Url == null ? "" : d.Url.Get();
        }

        public override void OnStringLoadSuccess(IVRCStringDownload result)
        {
            string url = _Of(result);
            if (step == 2 && url == uppers[number / 10000].Get()) _Lower();
            else if (step == 3 && url == lowers[number % 10000].Get()) _Answer(result.Result);
        }

        public override void OnStringLoadError(IVRCStringDownload result)
        {
            string url = _Of(result);
            bool upper = step == 2 && url == uppers[number / 10000].Get();
            if (!upper && (step != 3 || url != lowers[number % 10000].Get())) return;       // to a question that is over
            if (result.ErrorCode == 401) _Reason("untrusted");
            else if (upper || again > 0) _Reason("server");
            else
            {
                again++;                                // once more: the line may just have been cut
                _Upper();
            }
        }

        void _Answer(string s)
        {
            string[] rows = s != null && s.StartsWith("TVVIDEO|1|") && s.TrimEnd().EndsWith("\nend") ? s.Split(sepLine) : new string[0];
            string mine = number.ToString();
            for (int i = 1; i < rows.Length; i++)
            {
                // one row for every video that it can be when two people behind one line ask at once: only ours counts
                string[] f = rows[i].Trim().Split(sepField);
                if (f.Length < 3 || f[1] != mine) continue;
                if (f[0] == "n")
                {
                    _Reason(f[2]);
                    return;
                }
                int p;
                if (f[0] != "v" || f.Length < 4 || !int.TryParse(f[3], out p) || p < 0 || p >= places.Length) continue;
                if (f[2] != kind + mine) _Reason("page");                                   // another video with the same number
                else _Give(places[p]);
                return;
            }
            string state = rows.Length == 0 ? "" : rows[0].Trim().Split(sepField)[2];          // (something may stand behind it one day)
            if (state == "ok" || state == "again")
            {
                again++;                                // the upper half has not arrived there, or came by another line
                if (again < 3) _Upper();
                else _Reason("halves");
            }
            else _Reason(state == "busy" ? state : "server");
        }

        // ---- the answer ----------------------------------------------------------------------------------------
        /// <summary>The player gets it as if it had been put in by hand</summary>
        void _Give(VRCUrl url)
        {
            VRCUrlInputField f = _Field(at);
            bool there = _There(f, true);
            if (!there || _In(f).Length > 0)
            {
                if (!there) _Close();                   // (see _Look)
                _Quit();                                // or something else is being typed
                return;
            }
            bool right = _Right(at);
            bool locked = _Locked(at, f);
            if (locked || (!right && before[at].Length == 0))
            {
                _Reason(locked ? "locked" : "player");
                return;
            }
            Debug.Log("[NicoGateway] converted in " + (Time.realtimeSinceStartup - begun).ToString("0.0") + " s");
            giving = true;
            if (f.isFocused) _LetGo(f);
            if (!right)
            {
                _Tell(at, before[at]);
                if (owners[at] == null || (kinds[at] != null && !_Right(at)))
                {
                    giving = false;
                    _Reason("player");          // the player has not done it: the other kind would only show an error
                    return;
                }
            }
            f.SetUrl(url);
            for (int i = firsts[at]; i < firsts[at + 1]; i++)
            {
                if (targets[i] != null) targets[i].SendCustomEvent(events[i]);
            }
            if (after[at] != null) after[at].isOn = true;
            if (tidies[at] && _In(f) == url.Get()) f.SetUrl(VRCUrl.Empty);
            giving = false;
            _Quit();
        }

        /// <summary>Nothing has to be done for the right kind of player</summary>
        bool _Right(int i)
        {
            if (kinds[i] == null) return before[i].Length == 0;
            object o = kinds[i].GetProgramVariable(kindNames[i]);
            int v;
            return o == null || !int.TryParse(o.ToString(), out v) || v == kindValues[i];       // (that there is such a variable is seen to while the world is built)
        }

        // ---- what the person is told ---------------------------------------------------------------------------
        /// <summary>Words in the empty field, where its grey ones stand; "" = as it was. (Not over its own text: Unity puts that back at once. A field
        /// without grey words has got a board for them while the world was built)</summary>
        void _Say(string s)
        {
            if (says && _Seen() != now)
            {
                says = false;                   // something else has been written there by now: it stays, as it would have looked before
                _Write(_Seen(), tint);
                _Size(false);
                if (board != null) board.SetActive(false);
            }
            if (!says)
            {
                if (s.Length == 0) return;
                GameObject o = boards[at];
                board = o == null ? null : o.transform.parent.gameObject;
                VRCUrlInputField f = mains[at] == null ? _Field(at) : mains[at];
                if (o == null)
                {
                    if (f == null || f.placeholder == null) return;
                    o = f.placeholder.gameObject;
                }
                text = o.GetComponent<Text>();
                mesh = text == null ? o.GetComponent<TextMeshProUGUI>() : null;
                if (text == null && mesh == null) return;
                fitted = new Vector2(-1f, -1f);
                words = _Seen();
                tint = _Colour();
                _Size(true);
                Color typed = board != null || f.textComponent == null ? tint : f.textComponent.color;
                _Write(s, typed.a < 0.5f ? tint : typed);       // (grey on black would hardly be read)
            }
            else _Write(s.Length > 0 ? s : words, s.Length > 0 ? _Colour() : tint);
            if (s.Length == 0) _Size(false);
            says = s.Length > 0;
            now = s;
            if (board != null) _Board(_Field(at));
        }

        /// <summary>Grey words in a field make way for what is typed there. So does the board</summary>
        void _Board(VRCUrlInputField f)
        {
            if (board == null) return;
            bool on = says && f != null && !f.isFocused && _In(f).Length == 0;
            if (on) _Fit(f);
            if (board.activeSelf != on) board.SetActive(on);
        }

        /// <summary>The board lies over the whole field, or beside it if that is no more than a button. (Here and not while the world is built: many panels
        /// only get their sizes when they are shown)</summary>
        void _Fit(VRCUrlInputField f)
        {
            Rect size = f.GetComponent<RectTransform>().rect;
            if (text == null || (size.width == fitted.x && size.height == fitted.y)) return;
            fitted = new Vector2(size.width, size.height);
            float high = size.height > 0f ? size.height : 40f;
            bool over = size.width > high * 3f;
            float one = high / (over ? 50f : 40f);                     // the letters are up to 26 of these high
            Vector2 mid = new Vector2(0.5f, 0.5f);
            Vector2 all = over ? new Vector2(size.width / one, 50f) : new Vector2(640f, 40f);
            Vector2 end = over ? mid : new Vector2(1f, 0.5f);
            RectTransform r = board.GetComponent<RectTransform>();
            r.anchorMin = end;
            r.anchorMax = end;
            r.pivot = over ? mid : new Vector2(0f, 0.5f);
            r.anchoredPosition = over ? Vector2.zero : new Vector2(high * 0.25f, 0f);
            r.sizeDelta = all;
            r.localScale = new Vector3(one, one, 1f);
            RectTransform w = text.GetComponent<RectTransform>();      // (several times as large, and made small again: sharp letters)
            w.anchorMin = mid;
            w.anchorMax = mid;
            w.pivot = mid;
            w.anchoredPosition = Vector2.zero;
            w.sizeDelta = (all - new Vector2(20f, 8f)) / w.localScale.x;
            text.alignment = over ? TextAnchor.MiddleCenter : TextAnchor.MiddleLeft;
        }

        /// <summary>The letters of these fields are of very different sizes: there is one with room for eleven. What does not fit would be cut off, so it is made
        /// smaller, down to a third. off = as it was</summary>
        void _Size(bool on)
        {
            if (on)
            {
                fits = false;
                if (board != null) return;                                          // made for ours
                if (text != null)
                {
                    if (text.resizeTextForBestFit || text.verticalOverflow == VerticalWrapMode.Overflow) return;     // it fits, or nothing is cut off
                    size = text.fontSize;
                    least = text.resizeTextMinSize;
                    most = text.resizeTextMaxSize;
                }
                else
                {
                    if (mesh.enableAutoSizing) return;
                    size = mesh.fontSize;
                    least = mesh.fontSizeMin;
                    most = mesh.fontSizeMax;
                }
                if (size <= 0f) return;
                fits = true;
            }
            if (!fits) return;
            fits = on;
            if (text != null)
            {
                if (!on && !text.resizeTextForBestFit) return;                      // somebody else has seen to it by now
                text.resizeTextForBestFit = on;
                text.resizeTextMinSize = on ? Mathf.Max(1, (int)(size / 3f)) : (int)least;
                text.resizeTextMaxSize = (int)(on ? size : most);
            }
            else if (mesh != null)
            {
                if (!on && !mesh.enableAutoSizing) return;
                mesh.enableAutoSizing = on;
                mesh.fontSizeMin = on ? size / 3f : least;
                mesh.fontSizeMax = on ? size : most;
                if (!on) mesh.fontSize = size;                                      // (it is another one by now)
            }
        }

        string _Seen()
        {
            return text != null ? text.text : mesh != null ? mesh.text : "";
        }

        Color _Colour()
        {
            return text != null ? text.color : mesh != null ? mesh.color : tint;
        }

        void _Write(string s, Color c)
        {
            if (text != null)
            {
                text.text = s;
                text.color = c;
            }
            else if (mesh != null)
            {
                mesh.text = s;
                mesh.color = c;
            }
        }

        void _Reason(string why)
        {
            step = 4;
            since = Time.realtimeSinceStartup;
            _Say(_Words(why));
        }

        /// <summary>In the language that the viewer has chosen in VRChat</summary>
        string _Two(string japanese, string english)
        {
            string l = VRCPlayerApi.GetCurrentLanguage();
            return l != null && l.StartsWith("ja") ? japanese : english;
        }

        /// <summary>Short ones, at most 24 full-width letters: so they are still easy to read in a narrow field (see _Size)</summary>
        string _Words(string why)
        {
            if (why == "gone" || why == "wrong") return _Two("見つからない動画です", "Video not found");
            if (why == "private") return _Two("非公開の動画です", "This video is private");
            if (why == "later") return _Two("まだ公開されていない動画です", "This video is not public yet");
            if (why == "sensitive") return _Two("ログインが必要な動画です", "This video needs an account");
            if (why == "member") return _Two("会員限定の動画です", "For channel members only");
            if (why == "premium") return _Two("プレミアム会員限定の動画です", "For premium members only");
            if (why == "paid") return _Two("有料の動画です", "This video is not free");
            if (why == "region") return _Two("見られる国が限られた動画です", "Not available in every country");
            if (why == "long") return _Two("長すぎて流せない動画です", "This video is too long");
            if (why == "page") return _Two("変換ページで作った URL を貼ってください", "Please use the converter's page for this one");
            if (why == "live") return _Two("生放送は流せません", "Live broadcasts can't be played");
            if (why == "refused") return _Two("ニコニコに断られました", "Refused by Niconico");
            if (why == "down" || why == "changed") return _Two("ニコニコの返事を読めませんでした", "No useful answer from Niconico");
            if (why == "busy") return _Two("混雑中です。10 分ほどあとに貼り直してください", "Busy: please paste it again in about 10 minutes");
            if (why == "untrusted") return _Two("設定の「信頼されていないURLを許可する」をオンに", "Please turn on Allow Untrusted URLs in the settings");
            if (why == "halves") return _Two("変換できませんでした。もう一度貼ってください", "That did not work: please paste it again");
            if (why == "player") return _Two("先に AVPro（Live、Stream）に切り替えてください", "Please switch the player to AVPro (Live, Stream) first");
            if (why == "locked") return _Two("いまはロックされています", "The player is locked");
            if (why == "server") return _Two("変換サービスにつながりません", "No answer from the converter");
            return _Two("ここでは変換できない動画です", "This video can't be converted");      // "none", "relay", and what the gateway may say one day
        }
    }
}
