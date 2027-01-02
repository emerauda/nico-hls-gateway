using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UdonSharp;
using UdonSharpEditor;
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UI;
using VRC.SDK3.Components;
using VRC.Udon;
using Object = UnityEngine.Object;

namespace NicoHlsGateway.Editor
{
    /// <summary>An event of a script of a player</summary>
    struct Call
    {
        public UdonBehaviour target;
        public string name;
    }

    /// <summary>One way in which an address gets into a player, and what has to be known about it. (What the fields do: Runtime/NicoGateway.cs)</summary>
    class Place
    {
        public string player;                           // its name, for the list in the inspector
        public string note = "";                        // and what the author of the world should know about it
        public VRCUrlInputField field;                  // where the address stands
        public string variable = "";                    // not empty: that was only the pattern, this variable of the owner has the one that counts
        public Button button;                           // it goes into the player with a click on this. None: when the editing of the field ends
        public UdonBehaviour owner;
        public string clear = "", before = "", close = "";
        public UdonBehaviour kind;
        public string kindName = "";
        public int kindValue;
        public List<Call> calls = new List<Call>();     // what the player itself does then
        public Toggle after;
        public bool hides, shuts, tidies;
        public VRCUrlInputField main;                   // this one of the same panel has the place for words, and tells whether the player is locked
        public Component video;                         // the player behind it: one address after the other for the same one means that only the last one is wanted
        public bool list;                               // but not when they are all put into a list
        public string lacks = "";                       // the first of the events below that this version of the player does not have: then it is left alone
    }

    /// <summary>
    /// Everything that is known about the video players stands in this file: the part itself knows none of them.
    ///
    /// Their scripts are recognised by name. So this compiles whether a player is there or not, and no file of a player is changed or needed.
    /// A player that is not known here can be added in the inspector ("more"): then the events of its field are sent again as they are.
    /// </summary>
    static class Players
    {
        public static List<Place> Find(Scene scene, NicoGateway gateway)
        {
            var found = new List<Place>();
            var without = new HashSet<VRCUrlInputField>((gateway.without ?? new VRCUrlInputField[0]).Where(f => f != null));
            var scripts = All<UdonSharpBehaviour>(scene);
            foreach (var field in All<VRCUrlInputField>(scene))
            {
                var calls = Calls(field, "m_OnEndEdit");
                var place = calls.Select(c => ByEvent(c, scripts)).FirstOrDefault(p => p != null);
                if (place == null) continue;
                place.field = field;
                place.calls = calls;
                found.Add(place);
            }
            foreach (var place in scripts.SelectMany(ByScript))
            {
                place.lacks = Lacking(place.calls);
                if (!found.Any(p => p.field == place.field && p.button == place.button)) found.Add(place);
            }
            foreach (var p in found.Where(p => p.lacks.Length == 0)) p.lacks = Lacking(Own(p.owner, p.clear, p.before, p.close));
            found.RemoveAll(p => p.field == null || without.Contains(p.field) || !Here(p.field, scene) || (p.button != null && !Here(p.button, scene)));
            foreach (var p in found.Where(p => p.lacks.Length > 0).ToList())                   // a field with two buttons is left alone as a whole
            {
                foreach (var q in found.Where(q => q.field == p.field && q.lacks.Length == 0)) q.lacks = p.lacks;
            }
            foreach (var p in found.Where(p => p.main != null && !Here(p.main, scene))) p.main = null;
            foreach (var field in (gateway.more ?? new VRCUrlInputField[0]).Where(f => f != null).Distinct())
            {
                if (without.Contains(field) || !Here(field, scene) || found.Any(p => p.field == field)) continue;
                var calls = Calls(field, "m_OnEndEdit");
                var owner = calls.Select(c => c.target).FirstOrDefault();
                found.Add(new Place { player = field.name, field = field, owner = owner, video = owner, calls = calls, note = calls.Count > 0 ? Say.KIND : "" });
            }
            return found;
        }

        /// <summary>Was one added that is not in the scene, but in the file of a prefab?</summary>
        public static bool Strangers(Scene scene, NicoGateway gateway)
        {
            return (gateway.more ?? new VRCUrlInputField[0]).Any(f => f != null && f.gameObject.scene != scene);
        }

        // ---- the players ---------------------------------------------------------------------------------------
        /// <summary>Players whose field calls them when the editing ends. Null = this is none of these events</summary>
        static Place ByEvent(Call c, List<UdonSharpBehaviour> scripts)
        {
            var script = Script(c.target);
            switch (Name(script) + " " + c.name)
            {
                // iwaSync3 (looked at: 3.8.0). The panel for an address is only there while one can be put in, and closes itself with Enter
                case "HoshinoLabs.IwaSync3.Udon.IwaSync3 OnURLChanged":
                    return new Place { player = "iwaSync3", owner = c.target, before = "ModeLive", close = "Close", hides = true, shuts = true, video = Ref<Component>(script, "core") };
                // its queue. The line for an address is made from a pattern when the world starts
                case "HoshinoLabs.IwaSync3.Udon.Queuelist OnURLChanged":
                    return new Place { player = "iwaSync3 Queuelist", owner = c.target, variable = "_addressInput", before = "ModeLive", hides = true, list = true };

                // YamaPlayer 1.5 (1.5.22). It asks whether to play it now or later, and with which player. Without that window it just plays it
                case "Yamadev.YamaStream.UI.UIController PlayUrl":
                case "Yamadev.YamaStream.UI.UIController PlayUrlTop":
                    var yama = Ref<UdonSharpBehaviour>(script, "_controller");
                    var window = Ref<UdonSharpBehaviour>(script, "_modal");
                    if (window != null)
                    {
                        // (when it still asks about an address from before, it is closed with that one: its buttons would put the empty field into the queue)
                        var choice = Ref<Toggle>(script, "_modalAVProPlayer");
                        return new Place { player = "YamaPlayer", owner = Udon(window), clear = "Close", video = yama, after = choice, note = choice == null ? Say.KIND : "" };
                    }
                    return new Place
                    {
                        player = "YamaPlayer", owner = c.target, video = yama, before = "SetAVProPlayer",
                        kind = Kind(yama, "_videoPlayerType"), kindName = "_videoPlayerType", kindValue = 1,
                    };

                // KineL 2 (2.5.5, and as it is in 3.4.3). The button for the kind of player is on the panel with the settings, and goes to and fro: so it
                // has to be known which one is on. When the player is locked, the field is not there
                case "Kinel.VideoPlayer.Udon.Module.URLInputModule OnURLChanged":
                    var video = KinelVideo(Ref<UdonSharpBehaviour>(script, "videoPlayerUI"), scripts);
                    var kind = Kind(Ref<UdonSharpBehaviour>(video, "videoPlayerController"), "_currentMode");
                    var change = video == null ? null : scripts.FirstOrDefault(s => KinelSwitch(s).Length > 0 && InWorld(s) && Udon(s) != null
                                                             && KinelVideo(Ref<UdonSharpBehaviour>(s, "videoPlayerUI"), scripts) == video);
                    return new Place
                    {
                        player = "KineL v2", owner = Udon(change), video = video, before = change != null && kind != null ? KinelSwitch(change) : "",
                        kind = kind, kindName = "_currentMode", kindValue = 1, hides = true, tidies = true,
                        note = kind == null ? Say.KINEL : change == null ? Say.KIND : "",
                    };
                case "Kinel.VideoPlayer.Udon.Playlist.KinelQueuePlaylist OnQueueUpdate":
                    return new Place { player = "KineL v2 Queue", owner = c.target, before = "OnStreamModeSelect", hides = true, list = true };
            }
            return null;
        }

        /// <summary>Players that connect their fields and buttons themselves, when the world is built</summary>
        static IEnumerable<Place> ByScript(UdonSharpBehaviour script)
        {
            var udon = Udon(script);
            if (udon == null) yield break;              // a broken one: it cannot be told anything
            switch (Name(script))
            {
                // VizVid (1.8.3). The address is in the field first, and goes into the player with one of two buttons. At the end of the editing it only
                // chooses the kind of player, by what the address ends with
                case "JLChnToZ.VRC.VVMW.UIHandler":
                    var field = Ref<VRCUrlInputField>(script, "urlInput");
                    var play = Ref<Button>(script, "urlInputConfirmButton");
                    var now = Ref<Button>(script, "enforcePlayImmediatelyButton");
                    var core = Ref<Component>(script, "handler");
                    if (core == null) core = Ref<Component>(script, "core");
                    if (play == null)
                    {
                        yield return new Place { player = "VizVid", field = field, owner = udon, video = core, calls = Own(udon, "_OnURLEndEdit"), note = Say.KIND };
                        break;
                    }
                    yield return new Place { player = "VizVid", field = field, button = play, owner = udon, video = core, clear = "_InputCancelClick", calls = Own(udon, "_OnURLEndEdit", "_InputConfirmClick") };
                    if (now != null)
                        yield return new Place { player = "VizVid", field = field, button = now, owner = udon, video = core, clear = "_InputCancelClick", calls = Own(udon, "_OnURLEndEdit", "_EnforceImmedPlayClick") };
                    break;

                // KineL 3 (3.4.3). In its queue, an address is for the kind of player that is on. To change that would stop what is playing
                case "Kinel.VideoPlayer.V3.Udon.Interface.KinelUIController":
                    var video = Ref<UdonSharpBehaviour>(script, "controller");
                    var kind = Kind(video, "nowSelectedType");
                    foreach (string name in new[] { "inputField", "titleInputField" })                     // (the second one lies over the title)
                        yield return new Place
                        {
                            player = "KineL v3", field = Ref<VRCUrlInputField>(script, name), owner = udon, video = video, before = "OnSelectStream",
                            kind = kind, kindName = "nowSelectedType", kindValue = 1, calls = Own(udon, "OnURLChanged"), tidies = true,
                            main = name == "inputField" ? null : Ref<VRCUrlInputField>(script, "inputField"),
                        };
                    var add = Ref<Button>(script, "queueAddButton");
                    if (add != null)
                        yield return new Place
                        {
                            player = "KineL v3 Queue", field = Ref<VRCUrlInputField>(script, "queueInputField"), button = add, owner = udon, list = true,
                            kind = kind, kindName = "nowSelectedType", kindValue = 1, calls = Own(udon, "OnQueueAdd"), tidies = true, note = Say.KIND,
                        };
                    break;
            }
        }

        /// <summary>The event with which a part of KineL 2 changes the kind of player. (The second one is in no prefab of KineL's)</summary>
        static string KinelSwitch(UdonSharpBehaviour s)
        {
            string name = Name(s);
            return name == "Kinel.VideoPlayer.Udon.Controller.KinelGlobalSettingController" ? "OnModeChange"
                : name == "Kinel.VideoPlayer.Udon.Module.VideoModeChangeModule" ? "ChangeMode" : "";
        }

        /// <summary>The player that a panel of KineL 2 belongs to. The panel may still have it in the component with its settings (KineL copies it when
        /// the world is built), or nowhere, if there is only one</summary>
        static UdonSharpBehaviour KinelVideo(UdonSharpBehaviour panel, List<UdonSharpBehaviour> scripts)
        {
            if (panel == null) return null;
            var video = Ref<UdonSharpBehaviour>(panel, "videoPlayer");
            for (var t = panel.transform; t != null && video == null; t = t.parent)
            {
                foreach (var c in t.GetComponents<MonoBehaviour>())
                {
                    if (Name(c) == "Kinel.VideoPlayer.Scripts.KinelUIScript") video = Ref<UdonSharpBehaviour>(c, "videoPlayer");
                }
            }
            if (video != null) return video;
            var all = scripts.Where(s => Name(s) == "Kinel.VideoPlayer.Udon.KinelVideoPlayer" && InWorld(s)).ToList();
            return all.Count == 1 ? all[0] : null;
        }

        // ---- help ------------------------------------------------------------------------------------------------
        /// <summary>Also those that are switched off: panels often are</summary>
        public static List<T> All<T>(Scene scene) where T : Component
        {
            return scene.GetRootGameObjects().SelectMany(g => g.GetComponentsInChildren<T>(true)).ToList();
        }

        /// <summary>What is marked as "EditorOnly" does not get into the world</summary>
        public static bool InWorld(Component c)
        {
            for (var t = c.transform; t != null; t = t.parent)
            {
                if (t.CompareTag("EditorOnly")) return false;
            }
            return true;
        }

        /// <summary>In this scene, and in the world that is made of it. A script (or the list "more") can also name something in the file of a prefab: files
        /// are never written to</summary>
        static bool Here(Component c, Scene scene)
        {
            return c.gameObject.scene == scene && InWorld(c);
        }

        static string Name(Object o)
        {
            return o == null ? "" : o.GetType().FullName;
        }

        static UdonSharpBehaviour Script(UdonBehaviour udon)
        {
            return udon == null ? null : UdonSharpEditorUtility.GetProxyBehaviour(udon);
        }

        static UdonBehaviour Udon(UdonSharpBehaviour script)
        {
            return script == null ? null : UdonSharpEditorUtility.GetBackingUdonBehaviour(script);
        }

        /// <summary>The script that has the kind of player in this variable. Null when this version of it has no number with that name: then it is not known
        /// which one is on, and an event that goes to and fro must not be sent</summary>
        static UdonBehaviour Kind(UdonSharpBehaviour script, string name)
        {
            const BindingFlags own = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
            for (var t = script == null ? null : script.GetType(); t != null; t = t.BaseType)
            {
                var field = t.GetField(name, own);
                if (field == null) continue;
                var number = Type.GetTypeCode(field.FieldType);             // (also that of an enum)
                return number >= TypeCode.SByte && number <= TypeCode.UInt64 ? Udon(script) : null;
            }
            return null;
        }

        static T Ref<T>(Component c, string name) where T : Object
        {
            if (c == null) return null;
            var p = new SerializedObject(c).FindProperty(name);
            return p != null && p.propertyType == SerializedPropertyType.ObjectReference ? p.objectReferenceValue as T : null;
        }

        /// <summary>The first of these events that its script does not have. Udon says nothing about that: an address would be taken out of the field, and nothing would come back.
        /// (VizVid shows some of its own only to the compiler of UdonSharp: here they are not public. One with parameters has another name in Udon)</summary>
        static string Lacking(IEnumerable<Call> calls)
        {
            foreach (var c in calls.Where(c => c.name.Length > 0))
            {
                var script = Script(c.target);
                if (script != null && !script.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic).Any(m => m.Name == c.name && m.GetParameters().Length == 0)) return c.name;
            }
            return "";
        }

        static List<Call> Own(UdonBehaviour udon, params string[] names)
        {
            return names.Select(n => new Call { target = udon, name = n }).ToList();
        }

        /// <summary>The events of Udon that a field or a button sends, in their order. (Others, such as SetActive, cannot be sent again from Udon)</summary>
        static List<Call> Calls(Component c, string name)
        {
            var calls = new List<Call>();
            var list = new SerializedObject(c).FindProperty(name + ".m_PersistentCalls.m_Calls");
            for (int i = 0; list != null && i < list.arraySize; i++)
            {
                var one = list.GetArrayElementAtIndex(i);
                var udon = one.FindPropertyRelative("m_Target").objectReferenceValue as UdonBehaviour;
                if (udon == null || one.FindPropertyRelative("m_MethodName").stringValue != "SendCustomEvent") continue;
                if (one.FindPropertyRelative("m_CallState").intValue == 0) continue;            // off
                calls.Add(new Call { target = udon, name = one.FindPropertyRelative("m_Arguments.m_StringArgument").stringValue });
            }
            return calls;
        }
    }
}
