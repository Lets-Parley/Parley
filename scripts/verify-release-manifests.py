#!/usr/bin/env python3
"""Validate effective Parley workload image fields and OCI chart metadata."""
import argparse
import re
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


def provider_base(document, digest):
    """Derive the private services from the checked release tag before replacing it."""
    services = document["services"]
    app, db = services["app"], services["db"]
    if set(services) != {"app", "db"} or "ports" in db or any(
        "network_mode" in service for service in (app, db)
    ):
        raise ValueError("expected private app and database services")
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
        raise ValueError("expected a verified application image digest")
    if not re.fullmatch(r"postgres:16-alpine@sha256:[a-f0-9]{64}", db["image"]):
        raise ValueError("expected digest-pinned Postgres 16")
    if (document["volumes"] != {"parley-data": None}
            or db["volumes"] != ["parley-data:/var/lib/postgresql/data"]):
        raise ValueError("expected the persistent parley-data volume")
    password = db["environment"]["POSTGRES_PASSWORD"]
    if not re.fullmatch(r"\$\{POSTGRES_PASSWORD:\?[^}]+}", password):
        raise ValueError("expected the installation's required POSTGRES_PASSWORD")
    env = app["environment"]
    urls = [value for value in env if value.startswith("DATABASE_URL=")]
    if (urls != [f"DATABASE_URL=postgres://parley:{password}@db:5432/parley"]
            or db["environment"]["POSTGRES_USER"] != "parley"
            or db["environment"]["POSTGRES_DB"] != "parley"):
        raise ValueError("app and database must share the installation credentials")

    app.pop("ports", None)
    app["image"] = "ghcr.io/lets-parley/parley@" + digest
    env[env.index("BASE_URL=${BASE_URL:-http://localhost:8080}")] = (
        "BASE_URL=${BASE_URL:?set the public HTTPS origin}"
    )
    print(yaml.safe_dump(document, sort_keys=False), end="")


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
    parser.add_argument("--provider-digest", help="emit the private Compose base at this digest")
    args = parser.parse_args()
    if args.provider_digest is not None and args.format != "compose":
        parser.error("--provider-digest requires compose")
    try:
        with args.file.open(encoding="utf-8") as source:
            documents = [entry for entry in yaml.load_all(source, Loader=UniqueKeysLoader) if entry is not None]
        if not all(isinstance(document, dict) for document in documents):
            raise ValueError("expected YAML mappings")
        checks = {"compose": check_compose, "deployment": check_deployment, "chart": check_chart}
        checks[args.format](documents, args.expected)
        if args.provider_digest is not None:
            provider_base(documents[0], args.provider_digest)
    except (AttributeError, KeyError, OSError, TypeError, ValueError, yaml.YAMLError) as error:
        parser.exit(1, f"{args.file}: {error}\n")


if __name__ == "__main__":
    main()
