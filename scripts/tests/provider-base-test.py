#!/usr/bin/env python3
"""Check the provider base against two releases and deliberately broken inputs."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile

import yaml


root = Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory() as tmp:
    work = Path(tmp)
    (work / "scripts").mkdir()
    for script in ("render-release-manifests.sh", "verify-release-manifests.py"):
        shutil.copy(root / "scripts" / script, work / "scripts")
    shutil.copytree(root / "deploy/k8s", work / "deploy/k8s")
    source = yaml.safe_load((root / "docker-compose.yml").read_text())
    dest = work / "docker-compose.yml"

    password = secrets.token_hex(24)

    def render(version, digest, expected_error=None):
        dest.write_text(yaml.safe_dump(source))
        result = subprocess.run([work / "scripts/render-release-manifests.sh", version, digest,
                                 work, "--provider-base"], capture_output=True, text=True)
        if expected_error:
            if not result.returncode:
                raise AssertionError(f"expected rejection: {expected_error}")
            if expected_error not in result.stderr:
                raise AssertionError(result.stderr)
            return
        if result.returncode:
            raise AssertionError(result.stderr)
        manifest = work / f"parley-{version}-provider-base.yml"
        compose = ["docker", "compose", "-p", "provider-test", "-f", manifest,
                   "--env-file", "/dev/null", "config", "--format", "json"]
        env = dict(os.environ, POSTGRES_PASSWORD=password, BASE_URL="https://example.invalid")
        config = json.loads(subprocess.check_output(compose, env=env))
        assert config["volumes"]["parley-data"]["name"] == "provider-test_parley-data"
        db_env = config["services"]["db"]["environment"]
        app_env = config["services"]["app"]["environment"]
        assert db_env["POSTGRES_PASSWORD"] == password
        assert app_env["DATABASE_URL"] == f"postgres://parley:{password}@db:5432/parley"
        assert app_env["BASE_URL"] == "https://example.invalid"
        for missing in ("BASE_URL", "POSTGRES_PASSWORD"):
            result = subprocess.run(compose, env={**env, missing: ""}, capture_output=True)
            if not result.returncode:
                raise AssertionError(f"accepted missing {missing}")
        return config

    image = "ghcr.io/lets-parley/parley"
    old = "sha256:" + "1" * 64
    new = "sha256:" + "2" * 64
    app = source["services"]["app"]
    app["image"] = image + ":1.2.3"
    first = render("v1.2.3", old)
    assert first["services"]["app"]["image"] == image + "@" + old
    render("v1.2.4", new, "Compose app image")
    app["image"] = image + ":1.2.4"
    second = render("v1.2.4", new)
    assert second["services"]["app"]["image"] == image + "@" + new
    assert "ports" not in second["services"]["app"]
    assert "ports" not in second["services"]["db"]
    [mount] = second["services"]["db"]["volumes"]
    assert mount["source"] == "parley-data" and mount["target"] == "/var/lib/postgresql/data"
    first["services"]["app"]["image"] = image + "@" + new
    assert first == second, "an app release changed other deployment settings"

    db = source["services"]["db"]
    env = app["environment"]
    url_index = next(i for i, setting in enumerate(env) if setting.startswith("DATABASE_URL="))
    for obj, key, invalid, error in [
        (db, "image", db["image"].replace(":16-", ":17-"), "digest-pinned Postgres 16"),
        (db, "volumes", ["replacement:/var/lib/postgresql/data"], "persistent parley-data"),
        (db["environment"], "POSTGRES_PASSWORD", "hardcoded", "required POSTGRES_PASSWORD"),
        (env, url_index, "DATABASE_URL=postgres://parley:other@db:5432/parley",
         "app and database must share the installation credentials"),
    ]:
        previous = obj[key]
        obj[key] = invalid
        render("v1.2.4", new, error)
        obj[key] = previous
