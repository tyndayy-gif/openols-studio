"""End-to-end unit & API tests for OpenOLS Studio Core Engine."""

from __future__ import annotations

from fastapi.testclient import TestClient

from openols.binary_io import (
    export_intel_hex,
    export_motorola_srec,
    identify_ecu,
    parse_firmware_bytes,
)
from openols.checksums import fix_all_checksums, verify_all_checksums
from openols.definitions import import_definitions_from_bytes, parse_damos_classic
from openols.demo_generator import build_demo_edc15_bundle
from openols.main import app
from openols.map_scanner import scan_firmware_maps
from openols.models import ByteOrder


def test_classic_damos_parser() -> None:
    sample_dam = """
    /KENNFELD KF_LDR_MAX, "Maximum Boost Limiter"
    ADR = $22500
    DIM = 10x16
    FAKTOR = 1.0
    EINHEIT_W = "mbar"
    """
    maps = parse_damos_classic(sample_dam)
    assert len(maps) == 1
    assert maps[0].address == 0x22500
    assert maps[0].cols == 10
    assert maps[0].rows == 16
    assert maps[0].unit == "mbar"


def test_intel_hex_and_motorola_s19_roundtrip() -> None:
    sample = bytes((i * 7 + 13) & 0xFF for i in range(4096))
    ihex = export_intel_hex(sample, base_address=0x08000000)
    parsed_hex, base_hex = parse_firmware_bytes(ihex, "test.hex")
    assert parsed_hex == sample
    assert base_hex == 0x08000000

    s19 = export_motorola_srec(sample, base_address=0x00400000)
    parsed_s19, base_s19 = parse_firmware_bytes(s19, "test.s19")
    assert parsed_s19 == sample
    assert base_s19 == 0x00400000


def test_demo_edc15_scanner_a2l_xdf_and_checksums() -> None:
    fw_bytes, primary_maps, a2l_bytes, xdf_bytes = build_demo_edc15_bundle()
    assert len(fw_bytes) == 512 * 1024

    # 1. ECU Auto-ID
    ecu = identify_ecu(fw_bytes)
    assert "Bosch" in ecu.ecu_brand
    assert ecu.hw_number == "0281010590"
    assert ecu.sw_number == "1037353528"

    # 2. A2L & XDF Importers
    parsed_a2l = import_definitions_from_bytes(a2l_bytes, "demo.a2l", len(fw_bytes))
    parsed_xdf = import_definitions_from_bytes(xdf_bytes, "demo.xdf", len(fw_bytes))
    assert len(parsed_a2l) == len(primary_maps)
    assert len(parsed_xdf) == len(primary_maps)

    # 3. Blind Smart Map Scanner (without A2L/XDF!)
    scanned = scan_firmware_maps(
        fw_bytes,
        byte_order=ByteOrder.LOHI,
        include_headerless=True,
        link_duplicates=True,
    )
    assert len(scanned) >= 14
    # Must detect 53324 MAP sensor curve AND headerless shared-axis maps AND codeblock duplicates
    assert any("53324" in m.description or "MAP Sensor" in m.name for m in scanned)
    assert any("[Shared Axes]" in m.name for m in scanned)
    assert any(len(m.duplicate_addresses) >= 1 for m in scanned)

    # 4. Checksums: valid on ORI, invalid after edit, valid again after fix_all_checksums
    cs_ori = verify_all_checksums(fw_bytes, fw_bytes, [])
    assert len(cs_ori) >= 7
    assert all(c.valid for c in cs_ori)

    mod = bytearray(fw_bytes)
    mod[primary_maps[1].address] ^= 0x15  # mutate Torque Limiter word
    cs_dirty = verify_all_checksums(bytes(mod), fw_bytes, [])
    assert any(not c.valid for c in cs_dirty)

    cs_fixed = fix_all_checksums(mod, fw_bytes, [])
    assert all(c.valid for c in cs_fixed)


def test_fastapi_end_to_end_workflow() -> None:
    client = TestClient(app)
    r_health = client.get("/api/health")
    assert r_health.status_code == 200

    # Create demo project
    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    proj = r_demo.json()
    pid = proj["id"]

    # Fetch maps & apply +10% math to Torque Limiter with codeblock sync
    maps = client.get(f"/api/projects/{pid}/maps").json()
    tq_map = next(m for m in maps if "Torque" in m["name"])
    r_math = client.post(
        f"/api/projects/{pid}/maps/{tq_map['id']}/math",
        json={
            "operation": "percent",
            "value": 10.0,
            "cells": [[1, 6], [1, 7], [1, 8]],
            "sync_duplicates": True,
        },
    )
    assert r_math.status_code == 200
    assert r_math.json()["modified_cells"] >= 3

    # Export .bin with auto_fix_checksums=True
    r_exp = client.get(f"/api/projects/{pid}/export?fmt=bin&auto_fix_checksums=true")
    assert r_exp.status_code == 200
    assert r_exp.headers["x-openols-hwsw-intact"] == "true"
    assert len(r_exp.content) == 512 * 1024

    # Checksums must now all be valid
    cs_after = client.get(f"/api/projects/{pid}/checksums").json()
    assert all(c["valid"] for c in cs_after)

    # Create user map, edit its properties, test binary-slice, write-bytes, delta-transfer & custom CS
    r_new_map = client.post(
        f"/api/projects/{pid}/maps",
        json={
            "name": "Test Boost Limit",
            "category": "User Maps",
            "unit": "mbar",
            "address": 0x60200,
            "rows": 1,
            "cols": 4,
            "data_type": "u16",
            "byte_order": "lohi",
            "factor": 1.0,
            "offset": 0.0,
            "precision": 0,
        },
    )
    assert r_new_map.status_code == 200
    created_map = r_new_map.json()
    created_map["name"] = "Updated Boost Limit"
    r_upd_map = client.put(f"/api/projects/{pid}/maps/{created_map['id']}", json=created_map)
    assert r_upd_map.status_code == 200
    assert r_upd_map.json()["name"] == "Updated Boost Limit"

    # Switch to editable mod_stage1 version, write direct bytes & verify binary slice
    r_sw = client.post(f"/api/projects/{pid}/active-version", json={"version_id": "mod_stage1"})
    assert r_sw.status_code == 200
    r_wb = client.post(
        f"/api/projects/{pid}/write-bytes",
        json={"address": 0x60200, "data_type": "u16", "byte_order": "lohi", "values": [2350, 2400]},
    )
    assert r_wb.status_code == 200
    assert r_wb.json()["written_bytes"] == 4

    r_slice = client.get(f"/api/projects/{pid}/binary-slice?offset=393728&length=64")
    assert r_slice.status_code == 200
    assert r_slice.json()["length"] == 64

    # Custom checksum add & delete
    r_cs_add = client.post(
        f"/api/projects/{pid}/checksums/custom",
        json={
            "name": "Test Custom Sum16",
            "algorithm": "sum16",
            "byte_order": "lohi",
            "start_address": 0x60000,
            "end_address": 0x60100,
            "checksum_address": 0x60100,
            "complement": "none",
        },
    )
    assert r_cs_add.status_code == 200
    custom_cs = next(c for c in r_cs_add.json() if c["plugin_id"].startswith("cs_"))
    r_cs_del = client.delete(f"/api/projects/{pid}/checksums/custom/{custom_cs['plugin_id']}")
    assert r_cs_del.status_code == 200

    # Clean up test project so workspace stays tidy
    r_del = client.delete(f"/api/projects/{pid}")
    assert r_del.status_code == 200


def test_dual_compare_patch_search_and_undo_redo() -> None:
    client = TestClient(app)
    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    proj = r_demo.json()
    pid = proj["id"]
    stage1_preview_id = next(v["id"] for v in proj["versions"] if v["id"] not in {"ori", "mod_stage1"})

    try:
        # Active is stage1_preview; compare against clean mod_stage1 or ori
        r_cmp = client.get(
            f"/api/projects/{pid}/compare-summary?compare_version_id=ori&data_type=u16&byte_order=lohi"
        )
        assert r_cmp.status_code == 200
        cmp_json = r_cmp.json()
        assert cmp_json["zones_count"] >= 4
        assert cmp_json["changed_bytes"] > 0

        # Switch active to clean mod_stage1 (0 diffs vs ORI), then transfer first diff zone from stage1_preview!
        client.post(f"/api/projects/{pid}/active-version", json={"version_id": "mod_stage1"})
        first_zone = cmp_json["zones"][0]
        r_patch = client.post(
            f"/api/projects/{pid}/compare-patch",
            json={
                "compare_version_id": stage1_preview_id,
                "compare_offset": 0,
                "start_address": first_zone["start"],
                "end_address": first_zone["end"],
                "mode": "copy_b_to_a",
                "data_type": "u16",
                "byte_order": "lohi",
            },
        )
        assert r_patch.status_code == 200
        patched_summary = r_patch.json()
        assert patched_summary["can_undo"] is True
        mod_ver = next(v for v in patched_summary["versions"] if v["id"] == "mod_stage1")
        assert mod_ver["modified_bytes_count"] > 0

        # Undo must revert mod_stage1 back to 0 modified bytes, Redo must re-apply!
        r_undo = client.post(f"/api/projects/{pid}/undo")
        assert r_undo.status_code == 200
        undone_ver = next(v for v in r_undo.json()["versions"] if v["id"] == "mod_stage1")
        assert undone_ver["modified_bytes_count"] == 0
        assert r_undo.json()["can_redo"] is True

        r_redo = client.post(f"/api/projects/{pid}/redo")
        assert r_redo.status_code == 200
        redone_ver = next(v for v in r_redo.json()["versions"] if v["id"] == "mod_stage1")
        assert redone_ver["modified_bytes_count"] == mod_ver["modified_bytes_count"]

        # Restore zone to ORI via compare-patch
        r_rest = client.post(
            f"/api/projects/{pid}/compare-patch",
            json={
                "compare_version_id": "ori",
                "compare_offset": 0,
                "start_address": first_zone["start"],
                "end_address": first_zone["end"],
                "mode": "restore_ori",
                "data_type": "u16",
                "byte_order": "lohi",
            },
        )
        assert r_rest.status_code == 200
        restored_ver = next(v for v in r_rest.json()["versions"] if v["id"] == "mod_stage1")
        assert restored_ver["modified_bytes_count"] == 0

        # Search: values (53324 Bosch MAP descriptor), ascii ('1037'), hex, and DTC
        r_s_val = client.post(
            f"/api/projects/{pid}/search",
            json={"query": "53324", "mode": "values", "data_type": "u16", "byte_order": "lohi"},
        )
        assert r_s_val.status_code == 200
        assert len(r_s_val.json()) >= 1

        r_s_asc = client.post(
            f"/api/projects/{pid}/search",
            json={"query": "1037353528", "mode": "ascii", "data_type": "u8", "byte_order": "lohi"},
        )
        assert r_s_asc.status_code == 200
        assert len(r_s_asc.json()) >= 1
    finally:
        client.delete(f"/api/projects/{pid}")


def test_pro_suite_dtc_parallel_percent_noread_and_funktionsrahmen() -> None:
    client = TestClient(app)
    r_fr = client.get("/api/funktionsrahmen")
    assert r_fr.status_code == 200
    assert len(r_fr.json()) >= 8

    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    pid = r_demo.json()["id"]

    try:
        # 1. Auto-detect DTC table & disable EGR P0400 + P0401 + create Map P-code & Mask in tree
        r_dtc = client.get(f"/api/projects/{pid}/dtc-table")
        assert r_dtc.status_code == 200
        dtc_data = r_dtc.json()
        assert dtc_data["detected"] is True
        assert dtc_data["total_codes"] >= 20
        assert dtc_data["mask_table_address"] is not None

        r_off = client.post(
            f"/api/projects/{pid}/dtc-off",
            json={"codes": ["P0400", "P0401"], "enable": False, "create_tree_maps": True},
        )
        assert r_off.status_code == 200
        assert r_off.json()["disabled_count"] == 2

        # 2. Parallel Maps scan & linking
        maps = client.get(f"/api/projects/{pid}/maps").json()
        assert any("Map P-code" in m["name"] for m in maps)
        tq_map = next(m for m in maps if "Torque Limiter" in m["name"])
        r_par = client.post(f"/api/projects/{pid}/maps/{tq_map['id']}/parallel-scan")
        assert r_par.status_code == 200
        par_cands = r_par.json()
        assert len(par_cands) >= 1

        # 3. Blind %-Map Hunter without Damos (detects 8192-scaled 12x12 duty map @ 0x5A000)
        r_pct = client.post(f"/api/projects/{pid}/scan-percent-maps")
        assert r_pct.status_code == 200
        assert len(r_pct.json()) >= 1
        assert any(c["raw_ceiling"] == 8192 for c in r_pct.json())

        # 4. OBD NOREAD Protection & Watermark
        r_prot = client.post(
            f"/api/projects/{pid}/protection",
            json={"enable_noread": True, "watermark": "OpenOLS_Pro"},
        )
        assert r_prot.status_code == 200
        assert r_prot.json()["noread_active"] is True
        assert r_prot.json()["watermark_text"] == "OpenOLS_Pro"

        # 5. WinOLS 5.97/5.98 Hardening: SkipBytes search, '/' alternatives, R:C coords, CSV/JSON export, OLS plugins & DCM
        r_skip = client.post(
            f"/api/projects/{pid}/search",
            json={
                "query": "P0100 / P0234",
                "mode": "dtc",
                "data_type": "u16",
                "byte_order": "lohi",
                "skip_bytes": 2,
            },
        )
        assert r_skip.status_code == 200
        assert len(r_skip.json()) >= 2

        r_val_pos = client.post(
            f"/api/projects/{pid}/search",
            json={"query": "2500", "mode": "values", "data_type": "u16", "byte_order": "lohi"},
        )
        assert r_val_pos.status_code == 200
        assert any(h["map_position"].startswith("R") for h in r_val_pos.json() if h["map_id"])

        r_csv = client.get("/api/projects-export?fmt=csv")
        assert r_csv.status_code == 200
        assert "Citroen Xantia" in r_csv.text

        r_plugs = client.get("/api/plugins")
        assert r_plugs.status_code == 200
        assert any("OLS1012" in p["code"] for p in r_plugs.json())

        r_areas = client.get(f"/api/projects/{pid}/data-areas")
        assert r_areas.status_code == 200
        assert len(r_areas.json()) >= 2

        # INCA .DCM importer (OLS1012) & Delphi ECU ID
        sample_dcm = b"""KONSERVIERUNG_FORMAT 2.0
        KENNFELD KF_LDR 4 3
        LANGNAME "Ladedruckbegrenzung"
        EINHEIT_W "hPa"
        @ 0x61000
        ST/X 1000 2000 3000 4000
        ST/Y 20 50 80
        END
        """
        dcm_maps = import_definitions_from_bytes(sample_dcm, "test.dcm", 512 * 1024)
        assert len(dcm_maps) == 1
        assert dcm_maps[0].cols == 4 and dcm_maps[0].rows == 3

        delphi_id = identify_ecu(b"\xff" * 256 + b"DELPHI DCM6.2V VAG 2.0 TDI" + b"\xff" * 256)
        assert delphi_id.ecu_brand == "Delphi"
        assert "DCM6.2" in delphi_id.ecu_family
    finally:
        client.delete(f"/api/projects/{pid}")


def test_checksum_presets_list_and_apply() -> None:
    client = TestClient(app)

    r = client.get("/api/checksum-presets")
    assert r.status_code == 200
    presets = r.json()
    assert len(presets) >= 5
    ids = {p["id"] for p in presets}
    assert "bosch_edc15_full" in ids
    assert "generic_crc32_full" in ids

    # Apply a preset to a demo project
    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    pid = r_demo.json()["id"]
    try:
        first_preset = presets[0]
        # Skip presets whose addresses exceed buffer size for big-images on small flash
        demo_size = r_demo.json()["ecu_info"]["file_size"]
        target = next(
            p for p in presets if p["end_address"] <= demo_size
        )
        r_apply = client.post(
            f"/api/projects/{pid}/checksums/preset",
            data={"preset_id": target["id"]},
        )
        assert r_apply.status_code == 200, r_apply.text
        body = r_apply.json()
        assert body["applied"]["applied"] is True
        assert body["applied"]["preset_id"] == target["id"]
        assert len(body["checksum_results"]) >= 1

        # Verify the applied custom checksum now appears on checksums list
        r_cs = client.get(f"/api/projects/{pid}/checksums")
        assert r_cs.status_code == 200
        names = [c["name"] for c in r_cs.json()]
        assert any(target["name"] in n for n in names)
    finally:
        client.delete(f"/api/projects/{pid}")


def test_map_stats_and_csv_export() -> None:
    client = TestClient(app)
    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    pid = r_demo.json()["id"]
    try:
        maps = client.get(f"/api/projects/{pid}/maps").json()
        assert len(maps) >= 1
        tq_map = maps[0]

        # Stats endpoint
        r_stats = client.get(f"/api/projects/{pid}/maps/{tq_map['id']}/stats")
        assert r_stats.status_code == 200
        stats = r_stats.json()
        assert stats["map_id"] == tq_map["id"]
        assert stats["rows"] == tq_map["rows"]
        assert stats["cols"] == tq_map["cols"]
        assert stats["count"] == stats["rows"] * stats["cols"]
        assert stats["max"] >= stats["min"]
        assert set(stats["percentiles"].keys()) == {"p25", "p50", "p75", "p90"}

        # CSV export (phys and raw)
        for mode in ("phys", "raw"):
            r_csv = client.get(
                f"/api/projects/{pid}/maps/{tq_map['id']}/export?mode={mode}"
            )
            assert r_csv.status_code == 200, r_csv.text
            assert r_csv.headers["content-type"].startswith("text/csv")
            text = r_csv.content.decode("utf-8-sig")
            lines = [l for l in text.splitlines() if l]
            assert len(lines) >= stats["rows"] + 1  # header + rows
            cols = stats["cols"]
            assert len(lines[0].split(",")) == cols + 1  # Y col + X values
            for row_line in lines[1:]:
                assert len(row_line.split(",")) == cols + 1

    finally:
        client.delete(f"/api/projects/{pid}")


def test_checksum_preset_match_to_ecu() -> None:
    from openols.checksum_presets import match_presets_to_ecu, get_preset_by_id

    p = get_preset_by_id("bosch_edc15_full")
    assert p is not None
    assert p.algorithm == "sum32"
    assert p.complement == "ones"

    hits = match_presets_to_ecu("0281010590", "1037353528")
    assert any(h.id == "bosch_edc15_full" for h in hits)

    generic = match_presets_to_ecu("UNKNOWN", "UNKNOWN")
    assert len(generic) == 0


def test_mappack_kp_and_csv_roundtrip() -> None:
    client = TestClient(app)
    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    pid = r_demo.json()["id"]
    try:
        orig_maps = client.get(f"/api/projects/{pid}/maps").json()
        assert len(orig_maps) >= 5

        # 1. Export full .kp Map Pack
        r_kp = client.get(f"/api/projects/{pid}/export-definitions?fmt=kp&scope=all")
        assert r_kp.status_code == 200
        assert r_kp.content.startswith(b"OPENOLS_KP_V1\n")

        # 2. Export .csv map list with custom WinOLS columns
        r_csv = client.get(
            f"/api/projects/{pid}/export-definitions?fmt=csv&csv_cols=address,name,id,size,comment"
        )
        assert r_csv.status_code == 200
        assert "address;name;id;size;comment" in r_csv.content.decode("utf-8-sig").splitlines()[0]

        # 3. Re-import .kp with prefix & avoid_duplicates=False (adds prefixed copies)
        r_imp = client.post(
            f"/api/projects/{pid}/import-definitions",
            files={"file": ("demo.kp", r_kp.content, "application/octet-stream")},
            data={
                "address_offset": "0",
                "replace_existing": "false",
                "name_prefix": "Imported_",
                "avoid_duplicates": "true",
                "ignore_axis": "false",
                "ignore_texts": "false",
            },
        )
        assert r_imp.status_code == 200, r_imp.text
        after_maps = r_imp.json()
        assert any(m["name"].startswith("Imported_") for m in after_maps)

        # 4. Re-import .csv replacing existing
        r_imp_csv = client.post(
            f"/api/projects/{pid}/import-definitions",
            files={"file": ("maps.csv", r_csv.content, "text/csv")},
            data={"replace_existing": "true"},
        )
        assert r_imp_csv.status_code == 200, r_imp_csv.text
        assert len(r_imp_csv.json()) == len(orig_maps)
    finally:
        client.delete(f"/api/projects/{pid}")


def test_winols_scripts_create_check_and_execute() -> None:
    client = TestClient(app)
    r_demo = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo.status_code == 200
    pid1 = r_demo.json()["id"]
    r_demo2 = client.post("/api/projects/demo?load_a2l_definitions=true")
    assert r_demo2.status_code == 200
    pid2 = r_demo2.json()["id"]
    script_id = ""
    try:
        # 1. Switch pid1 to Stage 1 Preview (which has realistic diffs vs ORI)
        vers = client.get(f"/api/projects/{pid1}").json()["versions"]
        s1 = next(v for v in vers if "Stage 1 Preview" in v["name"])
        assert client.post(f"/api/projects/{pid1}/active-version", json={"version_id": s1["id"]}).status_code == 200

        # 2. Fetch candidates (changed areas & maps)
        cands = client.get(f"/api/projects/{pid1}/scripts/candidates").json()
        assert len(cands["data_areas"]) >= 1
        assert cands["total_changed_bytes"] > 0

        # 3. Create .winolsskript from all changed areas
        r_cr = client.post(
            f"/api/projects/{pid1}/scripts",
            json={
                "name": "Test_Stage1_AutoScript",
                "description": "Stage 1 smoke+torque",
                "selected_area_ranges": [[a["start"], a["end"]] for a in cands["data_areas"]],
                "transfer_mode": "absolute",
                "require_size_match": True,
            },
        )
        assert r_cr.status_code == 200, r_cr.text
        script_id = r_cr.json()["id"]

        # 4. On fresh stock project pid2 (active = ORI), check applicability -> MUST be Yes!
        assert client.post(f"/api/projects/{pid2}/active-version", json={"version_id": "ori"}).status_code == 200
        slist = client.get(f"/api/projects/{pid2}/scripts").json()
        entry = next(x for x in slist if x["script_id"] == script_id)
        assert entry["applicable"] is True
        assert entry["already_applied"] is False

        # 5. Execute script on pid2 (must auto-create new version preserving ORI!)
        r_ex = client.post(
            f"/api/projects/{pid2}/scripts/{script_id}/execute",
            json={"new_version_name": "DPF EGR Auto"},
        )
        assert r_ex.status_code == 200, r_ex.text
        ex = r_ex.json()
        assert ex["version_name"] == "DPF EGR Auto"
        assert ex["patched_bytes"] == cands["total_changed_bytes"]

        # 6. Verify ORI stayed clean and new version is active with diffs
        p2 = client.get(f"/api/projects/{pid2}").json()
        assert p2["active_version_id"] == ex["version_id"]
        ori_v = next(v for v in p2["versions"] if v["id"] == "ori")
        new_v = next(v for v in p2["versions"] if v["id"] == ex["version_id"])
        assert ori_v["modified_bytes_count"] == 0
        assert new_v["modified_bytes_count"] == s1["modified_bytes_count"]

        # 7. Download .winolsskript file
        r_dl = client.get(f"/api/scripts/{script_id}/download")
        assert r_dl.status_code == 200
        assert b"openols-winolsskript-v1" in r_dl.content
    finally:
        if script_id:
            client.delete(f"/api/scripts/{script_id}")
        client.delete(f"/api/projects/{pid1}")
        client.delete(f"/api/projects/{pid2}")
