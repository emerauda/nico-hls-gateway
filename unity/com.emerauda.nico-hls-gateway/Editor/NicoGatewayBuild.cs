using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using TMPro;
using UdonSharpEditor;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.Events;
using UnityEngine;
using UnityEngine.Events;
using UnityEngine.SceneManagement;
using UnityEngine.UI;
using VRC.SDK3.Components;
using VRC.SDKBase;
using VRC.Udon;
using Object = UnityEngine.Object;

namespace NicoHlsGateway.Editor
{
    /// <summary>
    /// While the world is built, and when the play mode begins: looks for the address fields of the players, puts NicoGateway before the events of
    /// each, and gives it the addresses of the gateway. All of this is only in the world that is being built. The scene and the players stay as they
    /// are, and an updated player is connected anew with the next build.
    ///
    /// Nothing that goes wrong here stops the build: then the players just work as they do without this part.
    /// </summary>
    class NicoGatewayBuild : IProcessSceneWithReport
    {
        /// <summary>After VizVid (-100) and YamaPlayer (-100 to -10) have connected themselves, and before UdonSharp takes over the values of the
        /// scripts (1). KineL 3 adds its events later (0), but behind: first stays first</summary>
        public int callbackOrder { get { return -5; } }

        const int UPPERS = 6000, LOWERS = 10000, PLACES = 1000;         // as in the gateway's docs/world.md
        public const int MOST = 32;                                     // _Enter0 ... _Enter31

        public void OnProcessScene(Scene scene, BuildReport report)
        {
            try
            {
                var all = Players.All<NicoGateway>(scene).Where(Players.InWorld).ToList();
                if (all.Count == 0) return;
                var on = all.Where(g => g.enabled && g.gameObject.activeInHierarchy).ToList();
                if (on.Count == 0) Debug.LogWarning("[NicoGateway] " + Say.OFF, all[0]);
                else Connect(scene, on[0]);
                if (on.Count > 1) Debug.LogWarning("[NicoGateway] " + Say.TWO, on[1]);
            }
            catch (Exception e)
            {
                Debug.LogWarning("[NicoGateway] " + Say.FAILED + "\n" + e);     // (no error: Unity counts a build with one as failed)
            }
        }

        static void Connect(Scene scene, NicoGateway g)
        {
            string root = Root(g.address);
            if (root == null)
            {
                Debug.LogWarning("[NicoGateway] " + Say.ADDRESS, g);
                return;
            }
            if (root.StartsWith("http:") && !EditorApplication.isPlayingOrWillChangePlaymode) Debug.LogWarning("[NicoGateway] " + Say.HTTP, g);
            if (Players.Strangers(scene, g)) Debug.LogWarning("[NicoGateway] " + Say.PREFAB, g);
            var udon = UdonSharpEditorUtility.GetBackingUdonBehaviour(g);
            var places = new List<Place>();
            var left = new HashSet<VRCUrlInputField>();
            foreach (var p in Players.Find(scene, g))
            {
                if (places.Count == MOST)
                {
                    Debug.LogWarning("[NicoGateway] " + Say.MANY, g);
                    break;
                }
                string name = "_Enter" + places.Count;
                bool first = p.lacks.Length == 0 && p.calls.Count > 0 && (p.button != null
                    ? First(p.button, () => p.button.onClick, "m_OnClick", udon, name)
                    : First(p.field, () => p.field.onEndEdit, "m_OnEndEdit", udon, name));
                if (first) places.Add(p);
                else if (left.Add(p.field)) Debug.LogWarning("[NicoGateway] " + p.player + ": " + (p.lacks.Length > 0 ? Say.Lacks(p.lacks) : Say.LEFT), p.field);
            }
            if (places.Count == 0)
            {
                if (left.Count == 0) Debug.LogWarning("[NicoGateway] " + Say.NONE, g);
                return;
            }

            g.uppers = Urls(root + "/u", UPPERS, "D4", ".png");
            g.lowers = Urls(root + "/l", LOWERS, "D4", ".txt");
            g.places = Urls(root + "/p", PLACES, "D3", ".m3u8");

            g.fieldNames = places.Select(p => p.variable).ToArray();
            g.owners = places.Select(p => p.owner).ToArray();
            g.clears = places.Select(p => p.clear).ToArray();
            g.before = places.Select(p => p.before).ToArray();
            g.closes = places.Select(p => p.close).ToArray();
            g.kinds = places.Select(p => p.kind).ToArray();
            g.kindNames = places.Select(p => p.kindName).ToArray();
            g.kindValues = places.Select(p => p.kindValue).ToArray();
            g.after = places.Select(p => p.after).ToArray();
            g.hides = places.Select(p => p.hides).ToArray();
            g.shuts = places.Select(p => p.shuts).ToArray();
            g.tidies = places.Select(p => p.tidies).ToArray();
            g.mains = places.Select(p => p.main).ToArray();
            var videos = places.Select(p => p.list ? null : p.video != null ? p.video : (Object)p.field).ToList();
            g.groups = videos.Select(v => v == null ? -1 : videos.IndexOf(v)).ToArray();
            g.boards = places.Select(p => p.variable.Length > 0 || Speaks(p.main != null ? p.main : p.field) ? null : Board(p.field)).ToArray();
            g.firsts = Enumerable.Range(0, places.Count + 1).Select(n => places.Take(n).Sum(p => p.calls.Count)).ToArray();
            g.targets = places.SelectMany(p => p.calls).Select(c => c.target).ToArray();
            g.events = places.SelectMany(p => p.calls).Select(c => c.name).ToArray();
            g.fields = places.Select(p => p.variable.Length > 0 ? null : p.field).ToArray();          // the last one: without it nothing is done at all
            Debug.Log("[NicoGateway] " + Regex.Replace(root, "[^/]{16}$", "…") + " ← " + string.Join(", ", places.Select(p => p.player)), g);
        }

        /// <summary>What there is to say stands where an empty field has its grey words. A field without any (YamaPlayer's: a small button, or the whole
        /// line with the title), or one that fades them, gets a board for it, over the field, or beside it when that is too small. It is only there while
        /// something is said, takes no clicks, and nothing of the player is changed. Returned is the object with the words, in letters
        /// of about 104 dots: with less they would be blurred in the world, with more the picture of the font would grow too large</summary>
        static GameObject Board(VRCUrlInputField field)
        {
            GameObject board = null;
            try
            {
                return Board(field, ref board);
            }
            catch (Exception e)
            {
                if (board != null) Object.DestroyImmediate(board);
                Debug.LogWarning("[NicoGateway] " + Say.SPEECHLESS + "\n" + e, field);
                return null;
            }
        }

        /// <summary>A font made of pictures has neither our letters nor other sizes</summary>
        static bool HasLetters(Font font)
        {
            return font != null && font.dynamic;
        }

        /// <summary>The grey words of the field can be read at any time. (VizVid fades its own unless somebody points at the field)</summary>
        static bool Speaks(VRCUrlInputField field)
        {
            var grey = field.placeholder as Text;
            if (grey != null ? !HasLetters(grey.font) : !(field.placeholder is TextMeshProUGUI)) return false;
            for (Transform t = field.placeholder.transform; t != null && t != field.transform; t = t.parent)
            {
                if (t.GetComponent<CanvasGroup>() != null) return false;
            }
            return true;
        }

        static GameObject Board(VRCUrlInputField field, ref GameObject board)
        {
            board = new GameObject("Nico HLS Gateway", typeof(RectTransform), typeof(CanvasRenderer), typeof(Image), typeof(LayoutElement)) { layer = field.gameObject.layer };
            board.SetActive(false);
            board.GetComponent<LayoutElement>().ignoreLayout = true;
            board.transform.SetParent(field.transform, false);          // (where on it and how large: NicoGateway._Fit, when it is shown)
            var ground = board.GetComponent<Image>();
            ground.color = new Color(0.1f, 0.1f, 0.1f);         // (nothing of what is under it may be seen)
            ground.raycastTarget = false;

            var o = new GameObject("Words", typeof(RectTransform), typeof(CanvasRenderer), typeof(Text)) { layer = board.layer };
            var w = (RectTransform)o.transform;
            w.SetParent(board.transform, false);
            var canvas = field.GetComponentsInParent<Canvas>(true).LastOrDefault();     // the outermost one counts, even while it is switched off
            var scaler = canvas == null || canvas.renderMode != RenderMode.WorldSpace ? null : canvas.GetComponent<CanvasScaler>();
            float dots = scaler == null || !scaler.enabled ? 1f : Mathf.Max(scaler.dynamicPixelsPerUnit, 1f);       // for each unit (VizVid's canvas: 4)
            int letters = Mathf.Max(Mathf.RoundToInt(104f / dots), 1);
            float one = dots > 104f ? dots / 4f : 26f / letters;                        // (with so many dots even letters one unit high are too large: then there is less room for them)
            w.localScale = new Vector3(one, one, 1f);
            var words = o.GetComponent<Text>();
            words.font = field.textComponent != null && HasLetters(field.textComponent.font) ? field.textComponent.font : Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            words.text = "";
            words.color = Color.white;
            words.fontSize = words.resizeTextMaxSize = letters;
            words.resizeTextMinSize = Mathf.FloorToInt(letters * 8f / 26f);
            words.resizeTextForBestFit = true;
            words.supportRichText = false;
            words.raycastTarget = false;
            return o;
        }

        /// <summary>The address without what does not belong to it. Null = it cannot be one</summary>
        public static string Root(string address)
        {
            Uri u;
            if (!Uri.TryCreate((address ?? "").Trim().TrimEnd('/'), UriKind.Absolute, out u)) return null;
            string a = u.AbsoluteUri;                   // (the name in small letters)
            return Regex.IsMatch(a, "^https?://[a-z0-9.-]+(:[0-9]+)?/w/(open|[A-Za-z0-9_-]{16})$") ? a : null;
        }

        static VRCUrl[] Urls(string start, int n, string digits, string end)
        {
            return Enumerable.Range(0, n).Select(i => new VRCUrl(start + i.ToString(digits) + end)).ToArray();
        }

        /// <summary>Puts our event before all others of this field or button. False = that was not possible, and they are as they were: ours behind the
        /// player's own would be worse than none</summary>
        static bool First(Component c, Func<UnityEventBase> e, string name, UdonBehaviour udon, string ours)
        {
            int n = e().GetPersistentEventCount();
            bool first = false;
            try
            {
                UnityEventTools.AddStringPersistentListener(e(), udon.SendCustomEvent, ours);
                var so = new SerializedObject(c);
                var list = so.FindProperty(name + ".m_PersistentCalls.m_Calls");
                if (list != null && list.arraySize == n + 1)
                {
                    list.MoveArrayElement(n, 0);
                    so.ApplyModifiedPropertiesWithoutUndo();
                    first = e().GetPersistentEventCount() == n + 1 && e().GetPersistentTarget(0) == udon;
                }
            }
            finally
            {
                for (int i = e().GetPersistentEventCount() - 1; i >= 0 && !first; i--)
                {
                    if (e().GetPersistentTarget(i) == udon) UnityEventTools.RemovePersistentListener(e(), i);
                }
            }
            return first;
        }
    }
}
