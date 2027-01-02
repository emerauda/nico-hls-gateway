using System;
using System.Collections.Generic;
using System.Linq;
using UdonSharpEditor;
using UnityEditor;
using UnityEngine;
using UnityEngine.SceneManagement;
using VRC.SDK3.Components;

namespace NicoHlsGateway.Editor
{
    [CustomEditor(typeof(NicoGateway))]
    class NicoGatewayInspector : UnityEditor.Editor
    {
        const string PREFAB = "Packages/com.emerauda.nico-hls-gateway/Nico HLS Gateway.prefab";
        const string GUIDE = "https://github.com/emerauda/nico-hls-gateway/blob/main/docs/";

        List<Place> found;

        public override void OnInspectorGUI()
        {
            if (UdonSharpGUI.DrawDefaultUdonSharpBehaviourHeader(target)) return;
            var g = (NicoGateway)target;
            serializedObject.Update();
            EditorGUILayout.HelpBox(Say.WHAT, MessageType.None);

            // ---- the fields of this scene
            if (g.gameObject.scene.IsValid())
            {
                EditorGUILayout.Space();
                using (new EditorGUILayout.HorizontalScope())
                {
                    EditorGUILayout.LabelField(Say.FIELDS, EditorStyles.boldLabel);
                    if (GUILayout.Button(Say.AGAIN, GUILayout.Width(110))) found = null;
                }
                if (found == null || found.Any(p => p.field == null)) found = Players.Find(g.gameObject.scene, g);
                if (found.Count == 0) EditorGUILayout.HelpBox(Say.NONE, MessageType.Warning);
                if (found.Count > NicoGatewayBuild.MOST) EditorGUILayout.HelpBox(Say.MANY, MessageType.Warning);
                var shown = new HashSet<VRCUrlInputField>();
                foreach (var p in found.Where(p => shown.Add(p.field)))
                {
                    using (new EditorGUI.DisabledScope(true)) EditorGUILayout.ObjectField(p.player, p.field, typeof(VRCUrlInputField), true);
                    if (p.lacks.Length > 0) EditorGUILayout.HelpBox(Say.Lacks(p.lacks), MessageType.Warning);
                    else if (p.calls.Count == 0) EditorGUILayout.HelpBox(Say.SILENT, MessageType.Warning);
                    else if (p.note.Length > 0) EditorGUILayout.HelpBox(p.note, MessageType.Info);
                }
            }

            // ---- what can be set
            EditorGUILayout.Space();
            EditorGUILayout.LabelField(Say.SETTINGS, EditorStyles.boldLabel);
            EditorGUI.BeginChangeCheck();
            EditorGUILayout.PropertyField(serializedObject.FindProperty("address"), new GUIContent(Say.SERVER, Say.SERVER_TIP));
            string root = NicoGatewayBuild.Root(serializedObject.FindProperty("address").stringValue);
            if (root == null) EditorGUILayout.HelpBox(Say.ADDRESS, MessageType.Error);
            else if (root.StartsWith("http:")) EditorGUILayout.HelpBox(Say.HTTP, MessageType.Warning);
            EditorGUILayout.PropertyField(serializedObject.FindProperty("more"), new GUIContent(Say.MORE, Say.MORE_TIP), true);
            if (g.gameObject.scene.IsValid() && Players.Strangers(g.gameObject.scene, g)) EditorGUILayout.HelpBox(Say.PREFAB, MessageType.Warning);
            EditorGUILayout.PropertyField(serializedObject.FindProperty("without"), new GUIContent(Say.WITHOUT, Say.WITHOUT_TIP), true);
            if (EditorGUI.EndChangeCheck()) found = null;
            serializedObject.ApplyModifiedProperties();

            // ---- what has to be set elsewhere
            if (root != null)
            {
                string host = new Uri(root).Host;
                EditorGUILayout.Space();
                EditorGUILayout.LabelField(Say.ELSEWHERE, EditorStyles.boldLabel);
                EditorGUILayout.HelpBox(Say.Domain(host), MessageType.Info);
                using (new EditorGUILayout.HorizontalScope())
                {
                    if (GUILayout.Button(Say.COPY)) EditorGUIUtility.systemCopyBuffer = host;
                    if (GUILayout.Button(Say.OPEN)) Application.OpenURL(GUIDE + (Say.Japanese ? "players.md" : "players.en.md"));
                }
            }
        }

        [MenuItem("GameObject/Nico HLS Gateway", false, 20)]
        static void Add(MenuCommand command)
        {
            var there = Players.All<NicoGateway>(SceneManager.GetActiveScene()).FirstOrDefault(Players.InWorld);
            if (there == null)
            {
                var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(PREFAB);
                if (prefab == null)
                {
                    Debug.LogWarning("[NicoGateway] " + PREFAB + Say.MISSING);
                    return;
                }
                var made = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
                Undo.RegisterCreatedObjectUndo(made, "Nico HLS Gateway");
                there = made.GetComponent<NicoGateway>();
            }
            Selection.activeGameObject = there.gameObject;      // (one is enough for a world)
            EditorGUIUtility.PingObject(there.gameObject);
        }
    }

    /// <summary>What the author of the world reads, in the language of the editor's computer</summary>
    static class Say
    {
        public static bool Japanese { get { return Application.systemLanguage == SystemLanguage.Japanese; } }

        static string In(string japanese, string english) { return Japanese ? japanese : english; }

        public static string WHAT { get { return In(
            "このオブジェクトをワールドに 1 つ置いておくと、下の欄に貼られたニコニコ動画の URL を、VRChat で流せる URL に変えてからプレイヤーに渡します。プレイヤーには手を加えません。再生するときに、プレイヤーの種類を AVPro（Live、Stream）に切り替えます。切り替えられないときは、一覧にそう出ます。",
            "With one of these in the world, an address of a video of Niconico (nicovideo.jp) that is put into one of the fields below is turned into one that VRChat can play before the player gets it. The players are not changed; for such a video they are switched to AVPro (\"Live\", \"Stream\"). The list says where that is not possible."); } }
        public static string FIELDS { get { return In("見つかった URL の入力欄", "Address fields in this scene"); } }
        public static string AGAIN { get { return In("もう一度さがす", "Look again"); } }
        public static string NONE { get { return In(
            "URL の入力欄が見つかりません。先に動画プレイヤーを置いてください。対応していないプレイヤーは、下の「ほかの入力欄」に入れます。",
            "No address field was found. Please put a video player into the scene first. The field of a player that is not known can be added under \"More fields\"."); } }
        public static string SILENT { get { return In(
            "この欄の On End Edit には、Udon のイベントがありません。ビルドのときには、つなぎません。",
            "\"On End Edit\" of this field sends no event to Udon: it will not be connected."); } }
        public static string Lacks(string name) { return In(
            "この版のプレイヤーには、まだ対応していません（「" + name + "」がありません）。ビルドのときには、つなぎません。",
            "This version of the player is not supported yet (it has no \"" + name + "\"): it will not be connected."); }
        public static string SETTINGS { get { return In("設定", "Settings"); } }
        public static string SERVER { get { return In("変換サーバー", "Gateway"); } }
        public static string SERVER_TIP { get { return In("自分のサーバーを使うときだけ変えます。https://…/w/… の形です。", "Only to be changed for a server of your own: https://…/w/…"); } }
        public static string ADDRESS { get { return In("変換サーバーの URL が正しくありません。https://…/w/… の形で入れてください。", "This cannot be the address of a gateway. It looks like https://…/w/…"); } }
        public static string HTTP { get { return In("http:// は、VRChat では使えません（エディターで試すとき専用）。", "http:// does not work in VRChat (only for tries in the editor)."); } }
        public static string MORE { get { return In("ほかの入力欄", "More fields"); } }
        public static string MORE_TIP { get { return In("自動で見つからないプレイヤーや、自作のスクリプトの URL の入力欄。プレイヤーの種類は切り替えないので、AVPro にしておいてください。", "Address fields of other players or of your own scripts. The kind of player is not switched there: please set it to AVPro."); } }
        public static string PREFAB { get { return In("「ほかの入力欄」に、シーンに無いもの（プレハブのファイルの中の欄）があります。シーンに置いたものを入れてください。", "One of \"More fields\" is not in the scene, but in the file of a prefab. Please use the one in the scene."); } }
        public static string WITHOUT { get { return In("使わない入力欄", "Fields to leave out"); } }
        public static string WITHOUT_TIP { get { return In("ここに入れた欄では、何もしません。", "Nothing is done in these fields."); } }
        public static string ELSEWHERE { get { return In("VRChat の側で要る設定", "To be set in VRChat"); } }
        public static string Domain(string host) { return In(
            "・Public と Group Public で流すには、VRChat のサイトの My Worlds → Edit World Info → Video Player Allowed Domains に " + host + " を入れます（初めてアップロードしたあと）。\n・見る人は、VRChat の設定で「信頼されていないURLを許可する」（Allow Untrusted URLs）をオンにします（どのインスタンスでも必要です）。",
            "- For Public and Group Public: add " + host + " to \"Video Player Allowed Domains\" (VRChat's website, My Worlds, Edit World Info), once the world has been uploaded.\n- Everybody who watches: turn on \"Allow Untrusted URLs\" in VRChat's settings. This is needed in every kind of instance."); }
        public static string COPY { get { return In("ドメインをコピー", "Copy the domain"); } }
        public static string OPEN { get { return In("説明を開く", "Open the guide"); } }
        public static string MISSING { get { return In(" が見つかりません。", " was not found."); } }

        public static string OFF { get { return In("オブジェクトがオフなので、ニコニコ動画の URL は変換しません。", "The object is switched off: addresses of Niconico are not converted."); } }
        public static string TWO { get { return In("Nico HLS Gateway が 2 つ以上あります。1 つだけを使います。", "There is more than one Nico HLS Gateway. Only one of them is used."); } }
        public static string FAILED { get { return In("準備に失敗しました。ワールドはビルドされますが、ニコニコ動画の URL は変換しません。", "Something went wrong. The world is built, but addresses of Niconico are not converted."); } }
        public static string MANY { get { return In("つなげられるのは 32 か所までなので、全部にはつなげません。使わない欄を「使わない入力欄」に入れてください。", "There are too many address fields: only 32 places can be connected, so some are left out. Please put some of them under \"Fields to leave out\"."); } }
        public static string SPEECHLESS { get { return In("この入力欄には、変換中の知らせを出せません。変換はします。", "Nothing can be said at this address field. Addresses are converted all the same."); } }
        public static string LEFT { get { return In("この入力欄にはつなげませんでした。", "this address field could not be connected."); } }
        public static string KINEL { get { return In("このパネルがどのプレイヤーのものか分かりません。プレイヤーを Stream にしておいてください。", "It is not clear which player this panel belongs to. Please leave that player on \"Stream\"."); } }
        public static string KIND { get { return In("この欄からは、プレイヤーの種類を切り替えられません。AVPro（Live、Stream）にしておいてください。", "The kind of player cannot be switched from this field. Please leave the player on AVPro (Live, Stream)."); } }
    }
}
