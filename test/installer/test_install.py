#!/usr/bin/env python3
"""Installer regression tests. Run with python3 -m unittest discover -s test/installer."""
import os
import pathlib
import pty
import select
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
INSTALLER = ROOT / "install.sh"


class InstallerTests(unittest.TestCase):
    def run_bash(self, code, env=None, tty_input=None):
        command = 'source "$INSTALLER"\n' + code
        environ = dict(os.environ, INSTALLER=str(INSTALLER), **(env or {}))
        if tty_input is None:
            return subprocess.run(["bash", "-c", command], env=environ,
                                  text=True, capture_output=True, timeout=15)
        master, slave = pty.openpty()
        proc = subprocess.Popen(["bash", "-c", command], env=environ,
                                stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        os.write(master, tty_input.encode())
        output = b""
        while proc.poll() is None:
            ready, _, _ = select.select([master], [], [], 5)
            if not ready:
                proc.kill()
                self.fail("installer prompt timed out")
            try:
                output += os.read(master, 65536)
            except OSError:
                break
        proc.wait(timeout=5)
        try:
            while True:
                output += os.read(master, 65536)
        except OSError:
            pass
        os.close(master)
        return subprocess.CompletedProcess(proc.args, proc.returncode, output.decode(), "")

    def test_node_installer_runs_the_release_bootstrap_with_yes(self):
        upstream = '#!/usr/bin/env bash\necho "NODE_ARGS:$*"\necho "NODE_ENV:$VpnPorts/$Proto/$TlsDomain"\nexit 0\n'
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d, "upstream.sh")
            path.write_text(upstream)
            result = self.run_bash(
                'curl() { cat "$UPSTREAM"; }; sudo() { "$@"; }; run_node_installer',
                {"UPSTREAM": str(path)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("NODE_ARGS:-y", result.stdout)
        self.assertIn("NODE_ENV:1194/udp/", result.stdout)

    def test_node_installer_accepts_an_existing_node(self):
        upstream = '#!/usr/bin/env bash\nexit 3\n'
        with tempfile.TemporaryDirectory() as d:
            path = pathlib.Path(d, "upstream.sh")
            path.write_text(upstream)
            result = self.run_bash(
                'curl() { cat "$UPSTREAM"; }; sudo() { "$@"; }; run_node_installer',
                {"UPSTREAM": str(path)})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("already installed", result.stderr)

    def test_node_download_failure_is_not_success(self):
        result = self.run_bash('curl() { return 22; }; run_node_installer')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Could not download", result.stderr)

    def test_summary_follows_node_and_precedes_logs_on_failure(self):
        result = self.run_bash('''
INTERACTIVE=1; YES=0
run_node_installer() { echo NODE_FINISHED; return 1; }
curl() { return 1; }
journalctl() { echo FOLLOW_LOGS; }
offer_node_and_logs native 2096 dashboard secret-key
''', tty_input="y\ny\n")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertLess(result.stdout.index("NODE_FINISHED"), result.stdout.index("Panel installation complete"))
        self.assertLess(result.stdout.index("Panel installation complete"), result.stdout.index("FOLLOW_LOGS"))
        self.assertIn("secret-key", result.stdout)
        self.assertIn("http://127.0.0.1:2096/dashboard/", result.stdout)
        self.assertIn("OVNode installation failed", result.stdout)

    def test_summary_after_success_and_when_node_skipped(self):
        for answer, should_run in (("y", True), ("n", False)):
            result = self.run_bash('''
INTERACTIVE=1; YES=0
run_node_installer() { echo NODE_FINISHED; }
curl() { return 1; }
offer_node_and_logs docker 2096 panel secret-key
''', tty_input=answer + "\nn\n")
            self.assertEqual(result.returncode, 0, result.stdout)
            self.assertEqual("NODE_FINISHED" in result.stdout, should_run)
            self.assertIn("secret-key", result.stdout)
            if should_run:
                self.assertLess(result.stdout.index("NODE_FINISHED"), result.stdout.index("Installation complete"))

    def test_noninteractive_summary_and_interactive_command(self):
        result = self.run_bash('''
parse_args interactive
[[ "$INTERACTIVE" == 1 ]]
YES=1
OVM_HOST_IP=127.0.0.1
curl() { return 0; }
offer_node_and_logs docker 443 /custom/ new-key
''')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("https://127.0.0.1:443/custom/", result.stderr)
        self.assertIn("new-key", result.stderr)



    def test_install_defaults_to_the_wizard_on_a_terminal(self):
        result = self.run_bash('parse_args install; echo "INTERACTIVE=$INTERACTIVE"', tty_input="")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("INTERACTIVE=1", result.stdout)
        result = self.run_bash('parse_args -y install; echo "INTERACTIVE=$INTERACTIVE"', tty_input="")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("INTERACTIVE=0", result.stdout)

    def test_node_settings_prompt_rejects_nothing_and_defaults_to_1194(self):
        result = self.run_bash('''
is_port_in_use() { return 1; }
YES=0
ask_node_settings
echo "PORT=$OVNODE_VPN_PORTS PROTO=$OVNODE_PROTO"
''', tty_input="45432\nboth\n\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("PORT=45432 PROTO=both", result.stdout)
        result = self.run_bash('YES=1; ask_node_settings; echo "PORT=$OVNODE_VPN_PORTS PROTO=$OVNODE_PROTO"')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("PORT=1194 PROTO=udp", result.stdout)

    def test_update_runs_the_downloaded_release_updater(self):
        with tempfile.TemporaryDirectory() as d:
            app = pathlib.Path(d, "app")
            app.mkdir()
            (app / "ovmanager-server").write_text("#!/bin/sh\nexit 0\n")
            (app / "ovmanager-server").chmod(0o755)
            (app / ".env").write_text(f"DataDir={d}/data\n")
            result = self.run_bash('''
INSTALL_DIR="$APP"; DATA_DIR="$DATA"; SERVER_BIN=ovmanager-server; FROM_SOURCE=0
fetch_release() {
    mkdir -p "$1"
    printf '#!/bin/sh\necho NEW_UPDATER "$@"\n' > "$1/ovmanager-server"
    chmod +x "$1/ovmanager-server"
}
do_update
''', {"APP": str(app), "DATA": f"{d}/data"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("NEW_UPDATER", result.stdout)
        self.assertIn("--install-dir " + str(app), result.stdout)
        self.assertIn("update --yes", result.stdout)

    def test_update_does_not_fall_through_to_install(self):
        result = self.run_bash('''
do_update() { echo UPDATED; }
do_install() { echo INSTALLED; }
main update
''')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("UPDATED", result.stdout)
        self.assertNotIn("INSTALLED", result.stdout)

    def test_node_settings_asks_for_sans(self):
        result = self.run_bash('''
is_port_in_use() { return 1; }
YES=0
ask_node_settings
echo "SAN=$OVNODE_TLS_DOMAIN"
''', tty_input="45432\nboth\n23.88.54.254\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("SAN=23.88.54.254", result.stdout)

    def _reinstall(self, purge_answer, d):
        data, dest = pathlib.Path(d, "data"), pathlib.Path(d, "app")
        data.mkdir()
        dest.mkdir()
        (data / "app.db").write_text("users")
        (dest / ".env").write_text("Port=1\n")
        return data, dest, self.run_bash(
            'DATA_DIR="$SANDBOX/data"; DEST="$SANDBOX/app"; YES=0\n'
            'check_root() { :; }; systemctl() { :; }\n'
            'is_tty() { return 0; }\n'
            'ask() { case "$1" in *Override*) echo y ;; *) echo "$PURGE" ;; esac; }\n'
            'do_update() { echo UPDATE_RAN; }\n'
            'has_systemd() { echo FRESH_INSTALL; return 1; }\n'
            'do_install', {"SANDBOX": d, "PURGE": purge_answer})

    def test_purge_keeps_a_copy_and_installs_fresh(self):
        with tempfile.TemporaryDirectory() as d:
            data, dest, result = self._reinstall("y", d)
            self.assertIn("FRESH_INSTALL", result.stdout + result.stderr)
            self.assertNotIn("UPDATE_RAN", result.stdout)
            self.assertFalse(data.exists())
            self.assertFalse((dest / ".env").exists())
            kept = list(pathlib.Path(d).glob("data.purged-*/app.db"))
            self.assertEqual([p.read_text() for p in kept], ["users"])

    def test_reinstall_without_purge_updates(self):
        with tempfile.TemporaryDirectory() as d:
            data, _, result = self._reinstall("n", d)
            self.assertIn("UPDATE_RAN", result.stdout)
            self.assertTrue((data / "app.db").exists())

    def test_only_sqlite_is_accepted(self):
        for code, env in (("parse_args --database postgres", None),
                          ("parse_args", {"OVM_DB_TYPE": "mysql"})):
            result = self.run_bash(code, env)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("SQLite only", result.stdout + result.stderr)
        self.assertEqual(self.run_bash("parse_args --database sqlite").returncode, 0)

    def test_env_keys_read_back_match_what_the_panel_reads(self):
        script = INSTALLER.read_text()
        for stale in ("k=PORT ", "k=URLPATH ", "\nDATA_DIR=$dest", "\nADMIN_USERNAME=", "\nHOST="):
            self.assertNotIn(stale, script)

    def test_cli_install_copies_the_installer_for_uninstall(self):
        with tempfile.TemporaryDirectory() as d:
            result = self.run_bash('BIN_DIR="$SANDBOX/bin"; mkdir -p "$SANDBOX/app"; install_cli "$SANDBOX/app"',
                                   {"SANDBOX": d})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(pathlib.Path(d, "app", "install.sh").is_file())
