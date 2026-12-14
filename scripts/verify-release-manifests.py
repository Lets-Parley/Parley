#!/usr/bin/env python3
"""Validate effective Parley workload image fields and OCI chart metadata."""
import argparse
from pathlib import Path

import yaml


class UniqueKeysLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        self.flatten_mapping(node)
        keys = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node, deep=deep)
            if key in keys:
                raise ValueError(f"duplicate YAML key: {key}")
            keys.add(key)
        return super().construct_mapping(node, deep=deep)


def check_compose(documents, expected):
    [document] = documents
    app = document["services"]["app"]
    if "include" in document or any(key in app for key in ("build", "extends", "profiles")):
        raise ValueError("app must use a direct image in the default Compose project")
    if app["image"] != expected:
        raise ValueError(f"Compose app image must equal {expected}")


def check_deployment(documents, expected):
    [deployment] = [
        entry for entry in documents
        if entry.get("apiVersion") == "apps/v1" and entry.get("kind") == "Deployment"
        and entry.get("metadata", {}).get("name") == "parley"
    ]
    containers = deployment["spec"]["template"]["spec"]["containers"]
    [parley] = [container for container in containers if container["name"] == "parley"]
    if parley["image"] != expected:
        raise ValueError(f"Parley Deployment container image must equal {expected}")


def check_chart(documents, expected):
    [chart] = documents
    if chart["name"] != "parley" or chart["version"] != expected or chart["appVersion"] != expected:
        raise ValueError(f"chart name, version and appVersion must match parley {expected}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("format", choices=("compose", "deployment", "chart"))
    parser.add_argument("file", type=Path)
    parser.add_argument("expected")
    args = parser.parse_args()
    try:
        with args.file.open(encoding="utf-8") as source:
            documents = [entry for entry in yaml.load_all(source, Loader=UniqueKeysLoader) if entry is not None]
        if not all(isinstance(document, dict) for document in documents):
            raise ValueError("expected YAML mappings")
        checks = {"compose": check_compose, "deployment": check_deployment, "chart": check_chart}
        checks[args.format](documents, args.expected)
    except (AttributeError, KeyError, OSError, TypeError, ValueError, yaml.YAMLError) as error:
        parser.exit(1, f"{args.file}: {error}\n")


if __name__ == "__main__":
    main()
