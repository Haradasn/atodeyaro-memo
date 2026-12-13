#!/usr/bin/env python3
"""Build the signed Apple Shortcut for あとでやろメモ.

Usage: python3 scripts/make-shortcut.py

Writes the unsigned plist to build/ (gitignored), then runs
`shortcuts sign --mode anyone` (macOS only) to produce
docs/shortcut/あとでやろメモ.shortcut. Re-runnable: UUIDs are derived from
fixed names, so the unsigned plist is identical between runs.

No secrets are written. On import, the Shortcuts app asks for the API token
and the app URL (WFWorkflowImportQuestions on the first two Text actions).

Flow (mirrors docs/shortcut.md):
  1. Dictate Text (ja-JP)
  2. key = yyyyMMddHHmmssSSS-<random 1..999999999>
  3. append "key<TAB>text" to Shortcuts/atodeyaro-outbox.txt (before sending)
  4. POST {URL}/api/memos
  5. notification with the dictated text
  6. resend every line of the outbox; stop (lines kept) on the first reply
     without "memo"; after the loop, overwrite the outbox
  7. current location -> city -> PATCH {URL}/api/memos/{id}/place
"""

import os
import plistlib
import subprocess
import sys
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UNSIGNED = os.path.join(ROOT, "build", "atodeyaro-memo.unsigned.shortcut")
SIGNED = os.path.join(ROOT, "docs", "shortcut", "あとでやろメモ.shortcut")

DEFAULT_URL = "https://atodeyaro-memo.vercel.app"
OUTBOX = "atodeyaro-outbox.txt"
OBJ = "￼"  # placeholder character for an inline variable

NS = uuid.UUID("6f1c2d3e-0000-4000-8000-a70de7a00000")


def uid(name):
    return str(uuid.uuid5(NS, name)).upper()


# ---- variable references -------------------------------------------------

def out(name, output_name):
    """Reference to the output of the action whose UUID is uid(name)."""
    return {"Type": "ActionOutput", "OutputUUID": uid(name), "OutputName": output_name}


REPEAT_ITEM = {"Type": "Variable", "VariableName": "Repeat Item"}
CURRENT_DATE = {"Type": "CurrentDate"}


def attachment(ref):
    return {"Value": ref, "WFSerializationType": "WFTextTokenAttachment"}


def tokens(*parts):
    """Text with inline variables: parts are str or reference dicts."""
    s = ""
    by_range = {}
    for p in parts:
        if isinstance(p, str):
            s += p
        else:
            pos = len(s.encode("utf-16-le")) // 2
            by_range["{%d, 1}" % pos] = p
            s += OBJ
    return {"Value": {"string": s, "attachmentsByRange": by_range},
            "WFSerializationType": "WFTextTokenString"}


def dictionary(pairs):
    items = [{"WFItemType": 0, "WFKey": tokens(k), "WFValue": v if isinstance(v, dict) else tokens(v)}
             for k, v in pairs]
    return {"Value": {"WFDictionaryFieldValueItems": items},
            "WFSerializationType": "WFDictionaryFieldValue"}


def if_input(ref):
    return {"Type": "Variable", "Variable": attachment(ref)}


# ---- actions -------------------------------------------------------------

def action(ident, params=None, name=None):
    p = dict(params or {})
    if name:
        p["UUID"] = uid(name)
    return {"WFWorkflowActionIdentifier": "is.workflow.actions." + ident,
            "WFWorkflowActionParameters": p}


def text(name, value):
    return action("gettext", {"WFTextActionText": value}, name)


def get_value(name, src, key):
    return action("getvalueforkey", {
        "WFGetDictionaryValueType": "Value",
        "WFDictionaryKey": key,
        "WFInput": attachment(src),
    }, name)


def notify(title, body):
    return action("notification", {
        "WFNotificationActionTitle": title,
        "WFNotificationActionBody": body,
        "WFNotificationActionSound": True,
    })


def control(ident, group, mode, extra=None, name=None):
    p = {"GroupingIdentifier": uid(group), "WFControlFlowMode": mode}
    p.update(extra or {})
    return action(ident, p, name)


URL = out("url", "Text")
TOKEN = out("token", "Text")


def post_memo(name, key_ref, text_ref):
    return action("downloadurl", {
        "WFURL": tokens(URL, "/api/memos"),
        "WFHTTPMethod": "POST",
        "ShowHeaders": True,
        "WFHTTPHeaders": dictionary([
            ("Authorization", tokens("Bearer ", TOKEN)),
            ("Content-Type", "application/json"),
        ]),
        "WFHTTPBodyType": "JSON",
        "WFJSONValues": dictionary([
            ("text", tokens(text_ref)),
            ("source", "shortcut"),
            ("idempotencyKey", tokens(key_ref)),
        ]),
    }, name)


def build_actions():
    a = []
    # Settings, filled in by the import questions (indices 0 and 1).
    a.append(text("url", DEFAULT_URL))
    a.append(text("token", ""))

    # 1. dictation
    a.append(action("dictatetext", {"WFSpeechLanguage": "ja-JP"}, "dictate"))
    DICTATED = out("dictate", "Dictated Text")

    # 2. idempotency key
    a.append(action("format.date", {
        "WFDateFormatStyle": "Custom",
        "WFDateFormat": "yyyyMMddHHmmssSSS",
        "WFDate": tokens(CURRENT_DATE),
    }, "date"))
    a.append(action("number.random", {
        "WFRandomNumberMinimum": 1,
        "WFRandomNumberMaximum": 999999999,
    }, "random"))
    a.append(text("key", tokens(out("date", "Formatted Date"), "-", out("random", "Random Number"))))
    KEY = out("key", "Text")

    # 3. outbox line, written before sending
    a.append(action("text.replace", {
        "WFInput": tokens(DICTATED),
        "WFReplaceTextFind": r"[\t\r\n]+",
        "WFReplaceTextReplace": " ",
        "WFReplaceTextRegularExpression": True,
    }, "oneline"))
    a.append(text("line", tokens(KEY, "\t", out("oneline", "Updated Text"), "\n")))
    a.append(action("file.append", {
        "WFFilePath": OUTBOX,
        "WFAppendFileWriteMode": "Append",
        "WFInput": tokens(out("line", "Text")),
    }))

    # 4. send
    a.append(post_memo("post", KEY, DICTATED))

    # 5. notification (the dictated text itself)
    a.append(notify("あとでやろメモ", tokens(DICTATED)))

    # 6. resend everything in the outbox
    a.append(action("file", {
        "WFGetFilePath": OUTBOX,
        "WFFileErrorIfNotFound": False,
        "WFShowFilePicker": False,
    }, "outbox"))
    a.append(action("text.split", {
        "text": tokens(out("outbox", "File")),
        "WFTextSeparator": "New Lines",
    }, "lines"))
    a.append(control("repeat.each", "loop", 0, {"WFInput": attachment(out("lines", "Split Text"))}))
    a.append(control("conditional", "nonempty", 0, {"WFInput": if_input(REPEAT_ITEM), "WFCondition": 100}))
    a.append(action("text.split", {
        "text": tokens(REPEAT_ITEM),
        "WFTextSeparator": "Custom",
        "WFTextCustomSeparator": "\t",
    }, "fields"))
    a.append(action("getitemfromlist", {
        "WFItemSpecifier": "First Item",
        "WFInput": attachment(out("fields", "Split Text")),
    }, "rkey"))
    a.append(action("getitemfromlist", {
        "WFItemSpecifier": "Last Item",
        "WFInput": attachment(out("fields", "Split Text")),
    }, "rtext"))
    a.append(post_memo("repost", out("rkey", "Item from List"), out("rtext", "Item from List")))
    a.append(get_value("rmemo", out("repost", "Contents of URL"), "memo"))
    # No "memo" in the reply (wrong token, invalid text, server error):
    # stop here so the outbox is not cleared.
    a.append(control("conditional", "failed", 0, {"WFInput": if_input(out("rmemo", "Dictionary Value")), "WFCondition": 101}))
    a.append(notify("あとでやろメモ", tokens("送れなかったメモがあります。次に使ったときに送り直します")))
    a.append(action("exit"))
    a.append(control("conditional", "failed", 2, name="failed-end"))
    a.append(control("conditional", "nonempty", 2, name="nonempty-end"))
    a.append(control("repeat.each", "loop", 2, name="loop-end"))
    # Every line was accepted: empty the outbox (a single newline; blank
    # lines are skipped above).
    a.append(text("empty", "\n"))
    a.append(action("documentpicker.save", {
        "WFInput": attachment(out("empty", "Text")),
        "WFAskWhereToSave": False,
        "WFSaveFileOverwrite": True,
        "WFFileDestinationPath": OUTBOX,
    }))

    # 7. place name for the memo saved in step 4
    a.append(get_value("memo", out("post", "Contents of URL"), "memo"))
    a.append(get_value("memoid", out("memo", "Dictionary Value"), "id"))
    a.append(action("getcurrentlocation", {}, "here"))
    a.append(action("properties.locations", {
        "WFContentItemPropertyName": "City",
        "WFInput": attachment(out("here", "Current Location")),
    }, "city"))
    a.append(action("downloadurl", {
        "WFURL": tokens(URL, "/api/memos/", out("memoid", "Dictionary Value"), "/place"),
        "WFHTTPMethod": "PATCH",
        "ShowHeaders": True,
        "WFHTTPHeaders": dictionary([
            ("Authorization", tokens("Bearer ", TOKEN)),
            ("Content-Type", "application/json"),
        ]),
        "WFHTTPBodyType": "JSON",
        "WFJSONValues": dictionary([("place", tokens(out("city", "City")))]),
    }))
    return a


def build():
    return {
        "WFWorkflowActions": build_actions(),
        "WFWorkflowClientVersion": "2302.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 4282601983, "WFWorkflowIconGlyphNumber": 59511},
        "WFWorkflowImportQuestions": [
            {"ActionIndex": 0, "Category": "Parameter", "ParameterKey": "WFTextActionText",
             "Text": "アプリのURL（変えていなければそのままで大丈夫です）", "DefaultValue": DEFAULT_URL},
            {"ActionIndex": 1, "Category": "Parameter", "ParameterKey": "WFTextActionText",
             "Text": "API_TOKEN の値を貼り付けてください", "DefaultValue": ""},
        ],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowTypes": [],
        "WFWorkflowHasShortcutInputVariables": False,
        "WFQuickActionSurfaces": [],
    }


def main():
    data = build()
    os.makedirs(os.path.dirname(UNSIGNED), exist_ok=True)
    os.makedirs(os.path.dirname(SIGNED), exist_ok=True)
    with open(UNSIGNED, "wb") as f:
        plistlib.dump(data, f, fmt=plistlib.FMT_BINARY, sort_keys=True)
    with open(UNSIGNED, "rb") as f:
        if plistlib.load(f) != data:
            sys.exit("plist round-trip mismatch")
    print("unsigned:", UNSIGNED)
    if os.path.exists(SIGNED):
        os.remove(SIGNED)
    subprocess.run(["shortcuts", "sign", "--mode", "anyone", "--input", UNSIGNED, "--output", SIGNED], check=True)
    print("signed:  ", SIGNED)


if __name__ == "__main__":
    main()
