"""Check an unsigned, unconfigured build without opening the app or Keychain."""
import json
import plistlib
import sys
from pathlib import Path


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def info(bundle):
    data = plistlib.loads((bundle / "Info.plist").read_bytes())
    require(not data["KeychainPrefix"], "Unexpected Keychain provisioning")
    require(data["PublicOAuth"] and not any(data["PublicOAuth"].values()), "Unexpected OAuth configuration")
    require(not (bundle / "embedded.mobileprovision").exists(), "Unexpected provisioning profile")
    require(not (bundle / "_CodeSignature").exists(), "Expected an unsigned build")
    return data


app = Path(sys.argv[1])
require(info(app)["CFBundleIdentifier"] == "org.shoug.link.staging", "Unexpected application ID")
plugins = list((app / "PlugIns").glob("*.appex"))
require(len(plugins) == 1, "Expected exactly one embedded extension")
extension = info(plugins[0])["NSExtension"]
require(extension["NSExtensionPointIdentifier"] == "com.apple.share-services", "Missing sharing entry point")
require(extension["NSExtensionAttributes"]["NSExtensionActivationRule"] == {
    "NSExtensionActivationSupportsWebURLWithMaxCount": 1
}, "Share extension must take one web URL")
data = json.loads((app / "Metadata.appintents" / "extract.actionsdata").read_text())
require(set(data["actions"]) == {
    "CopyShortLink", "CreateShortLink", "FindLinks", "GenerateQR", "GetShortLink", "OpenLinkManager"
}, "Unexpected App Intents")
require(all(entry["isAuthPolExplicit"] for entry in data["actions"].values()), "Missing explicit authentication policy")
create = {p["name"]: p["isOptional"] for p in data["actions"]["CreateShortLink"]["parameters"]}
require(create == {"destination": False, "slug": True, "linkName": True, "destinationParts": False},
        "Unexpected creation parameters")
parts = next(p for p in data["actions"]["CreateShortLink"]["parameters"] if p["name"] == "destinationParts")
require(parts["typeSpecificMetadata"] == [
    "LNValueTypeSpecificMetadataKeyDefaultValue", {"string": {"wrapper": "keep"}}
], "Existing Shortcuts must keep the full URL by default")
enum_id = parts["valueType"]["linkEnumeration"]["wrapper"]["identifier"]
options = next(e for e in data["enums"] if e["identifier"] == enum_id)
require({c["identifier"] for c in options["cases"]} == {"keep", "withoutQuery", "withoutFragment", "withoutBoth"},
        "Unexpected destination adjustments")
find = {p["name"]: p for p in data["actions"]["FindLinks"]["parameters"]}
require(set(find) == {"search", "favorites", "matchShortURL"} and find["search"]["isOptional"], "Unexpected search parameters")
for name in ("favorites", "matchShortURL"):
    require(find[name]["typeSpecificMetadata"] == [
        "LNValueTypeSpecificMetadataKeyDefaultValue", {"int": {"wrapper": 0}}
    ], f"{name} must be off by default")
require(find["matchShortURL"]["valueType"] == find["favorites"]["valueType"], "Expected a Boolean search option")
require(find["matchShortURL"]["title"]["key"] == "主URLの完全一致", "Missing explicit primary URL option")
require(set(data["entities"]) == {"SavedLink"} and not data["entities"]["SavedLink"]["properties"],
        "Unexpected public entity properties")
result = data["actions"]["FindLinks"]["outputType"]["array"]["wrapper"]["memberValueType"]
require(result["entity"]["wrapper"]["typeName"] == "SavedLink", "Search must return saved links")
print("Unsigned default build checked. OAuth disabled, 1 Share Extension, 6 App Intents.")
