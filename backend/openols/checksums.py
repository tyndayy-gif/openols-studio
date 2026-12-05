"""
Universal ECU Checksum Verification & Correction Engine:
1. ORI-Guided Sector Checksum Auto-Discovery (detects exact CRC32, Sum32, Sum16, and Bosch C167 Complement Pairs
   that validate the original stock ORI dump, then verifies and fixes MOD automatically!).
2. Custom User-Defined Checksum Ranges (Sum8, Sum16, Sum32, XOR16, CRC16-CCITT, CRC32 IEEE in LoHi/HiLo).
"""

from __future__ import annotations

import struct
import zlib

import numpy as np

from .models import ByteOrder, ChecksumBlockResult, CustomChecksumRange


def crc16_ccitt(data: bytes, init: int = 0xFFFF) -> int:
    crc = init
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return crc


def compute_custom_checksum(data: bytes, cfg: CustomChecksumRange) -> int:
    """Compute raw integer checksum for `data[start_address : end_address]` excluding overlap with checksum_address."""
    start = max(0, min(len(data), cfg.start_address))
    end = max(start, min(len(data), cfg.end_address))
    segment = bytearray(data[start:end])

    # Zero out checksum storage bytes if checksum_address lies inside [start, end)
    cs_width = _algo_byte_width(cfg.algorithm)
    if start <= cfg.checksum_address < end:
        rel = cfg.checksum_address - start
        for k in range(rel, min(len(segment), rel + cs_width)):
            segment[k] = 0

    raw_bytes = bytes(segment)
    order_prefix = "<" if cfg.byte_order == ByteOrder.LOHI else ">"

    if cfg.algorithm == "sum8":
        val = int(np.sum(np.frombuffer(raw_bytes, dtype=np.uint8), dtype=np.uint64)) & 0xFF
        mask = 0xFF
    elif cfg.algorithm == "sum16":
        even = (len(raw_bytes) // 2) * 2
        arr = np.frombuffer(raw_bytes[:even], dtype=f"{order_prefix}u2")
        val = int(np.sum(arr, dtype=np.uint64)) & 0xFFFF
        mask = 0xFFFF
    elif cfg.algorithm == "sum32":
        even = (len(raw_bytes) // 2) * 2
        arr = np.frombuffer(raw_bytes[:even], dtype=f"{order_prefix}u2")
        val = int(np.sum(arr, dtype=np.uint64)) & 0xFFFFFFFF
        mask = 0xFFFFFFFF
    elif cfg.algorithm == "xor16":
        even = (len(raw_bytes) // 2) * 2
        arr = np.frombuffer(raw_bytes[:even], dtype=f"{order_prefix}u2")
        val = int(np.bitwise_xor.reduce(arr)) if len(arr) > 0 else 0
        mask = 0xFFFF
    elif cfg.algorithm == "crc16":
        val = crc16_ccitt(raw_bytes)
        mask = 0xFFFF
    else:  # crc32
        val = zlib.crc32(raw_bytes) & 0xFFFFFFFF
        mask = 0xFFFFFFFF

    if cfg.complement == "ones":
        val = (~val) & mask
    elif cfg.complement == "twos":
        val = (-val) & mask

    return val


def _algo_byte_width(algo: str) -> int:
    if algo == "sum8":
        return 1
    if algo in ("sum16", "xor16", "crc16"):
        return 2
    return 4


def _read_int(data: bytes, addr: int, width: int, order: ByteOrder) -> int:
    end = "little" if order == ByteOrder.LOHI else "big"
    return int.from_bytes(data[addr : addr + width], end, signed=False)


def _write_int(buf: bytearray, addr: int, width: int, val: int, order: ByteOrder) -> None:
    end = "little" if order == ByteOrder.LOHI else "big"
    buf[addr : addr + width] = (val & ((1 << (width * 8)) - 1)).to_bytes(width, end, signed=False)


def auto_discover_ori_checksum_blocks(ori_data: bytes) -> list[dict]:
    """
    Inspect standard ECU flash zones & sector boundaries in ORI stock firmware
    to discover active hardware/bootloader checksum blocks automatically:
    - Bosch C167 / EDC15 / ME7 64-bit `(Sum32, ~Sum32)` complement pairs (`u32 + inv_u32 == 0xFFFFFFFF`)
    - Sector / Full-image IEEE `CRC32` trailers (TriCore / MPC5xx / SH705x / Universal)
    - Sector / Full-image 32-bit modular word sums (`Sum32` in LoHi & HiLo)
    """
    n = len(ori_data)
    if n < 64:
        return []

    found: list[dict] = []
    seen_cs_addrs: set[int] = set()

    # Candidate zones: full binary + standard 16KB / 32KB / 64KB / 128KB / 256KB / 512KB flash blocks
    zones: list[tuple[int, int]] = [(0, n)]
    for blk_sz in (0x4000, 0x8000, 0x10000, 0x20000, 0x40000, 0x80000):
        if n > blk_sz and n % blk_sz == 0:
            for s in range(0, n, blk_sz):
                zones.append((s, s + blk_sz))

    for start, end in zones:
        if end - start < 64:
            continue

        # 1. Check 8-byte Bosch Complement Pair `(Sum32, ~Sum32)` at `end - 8`
        cs8_addr = end - 8
        if cs8_addr not in seen_cs_addrs and cs8_addr > start:
            for order in (ByteOrder.LOHI, ByteOrder.HILO):
                v1 = _read_int(ori_data, cs8_addr, 4, order)
                v2 = _read_int(ori_data, cs8_addr + 4, 4, order)
                if v1 not in (0, 0xFFFFFFFF) and ((v1 ^ v2) == 0xFFFFFFFF):
                    prefix = "<" if order == ByteOrder.LOHI else ">"
                    words = np.frombuffer(ori_data[start:cs8_addr], dtype=f"{prefix}u2")
                    calc_sum = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
                    if calc_sum == v1:
                        seen_cs_addrs.add(cs8_addr)
                        found.append(
                            {
                                "kind": "bosch_complement32",
                                "name": f"Bosch Complement Sum32 (0x{start:05X}–0x{cs8_addr - 1:05X})",
                                "start": start,
                                "end": cs8_addr,
                                "cs_addr": cs8_addr,
                                "order": order,
                            }
                        )
                        break

        # 2. Check 4-byte CRC32 or Sum32 trailer at `end - 4`
        cs4_addr = end - 4
        if cs4_addr not in seen_cs_addrs and cs4_addr - 4 not in seen_cs_addrs and cs4_addr > start:
            calc_crc = zlib.crc32(ori_data[start:cs4_addr]) & 0xFFFFFFFF
            for order in (ByteOrder.LOHI, ByteOrder.HILO):
                stored = _read_int(ori_data, cs4_addr, 4, order)
                if stored in (0, 0xFFFFFFFF):
                    continue
                if stored == calc_crc:
                    seen_cs_addrs.add(cs4_addr)
                    found.append(
                        {
                            "kind": "crc32",
                            "name": f"Flash Block CRC32 (0x{start:05X}–0x{cs4_addr - 1:05X})",
                            "start": start,
                            "end": cs4_addr,
                            "cs_addr": cs4_addr,
                            "order": order,
                        }
                    )
                    break

                prefix = "<" if order == ByteOrder.LOHI else ">"
                even_end = start + ((cs4_addr - start) // 2) * 2
                words = np.frombuffer(ori_data[start:even_end], dtype=f"{prefix}u2")
                calc_sum32 = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
                if stored == calc_sum32:
                    seen_cs_addrs.add(cs4_addr)
                    found.append(
                        {
                            "kind": "sum32",
                            "name": f"Modular Sum32 (0x{start:05X}–0x{cs4_addr - 1:05X})",
                            "start": start,
                            "end": cs4_addr,
                            "cs_addr": cs4_addr,
                            "order": order,
                        }
                    )
                    break

    return found


def verify_all_checksums(
    mod_data: bytes,
    ori_data: bytes,
    custom_ranges: list[CustomChecksumRange],
) -> list[ChecksumBlockResult]:
    """Verify both auto-discovered ORI checksum blocks and custom user-configured checksum blocks."""
    results: list[ChecksumBlockResult] = []

    # 1. Auto-discovered blocks from ORI
    for idx, blk in enumerate(auto_discover_ori_checksum_blocks(ori_data)):
        start, end, cs_addr = blk["start"], blk["end"], blk["cs_addr"]
        order: ByteOrder = blk["order"]
        if cs_addr + 4 > len(mod_data):
            continue

        if blk["kind"] == "bosch_complement32" and cs_addr + 8 <= len(mod_data):
            prefix = "<" if order == ByteOrder.LOHI else ">"
            words = np.frombuffer(mod_data[start:end], dtype=f"{prefix}u2")
            calc_v1 = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
            calc_v2 = (~calc_v1) & 0xFFFFFFFF
            st_v1 = _read_int(mod_data, cs_addr, 4, order)
            st_v2 = _read_int(mod_data, cs_addr + 4, 4, order)
            results.append(
                ChecksumBlockResult(
                    plugin_id=f"auto_{idx}",
                    name=blk["name"],
                    algorithm=f"Bosch Sum32+Inv ({order.value.upper()})",
                    start_address=start,
                    end_address=end,
                    checksum_address=cs_addr,
                    stored_value=f"0x{st_v1:08X} / 0x{st_v2:08X}",
                    calculated_value=f"0x{calc_v1:08X} / 0x{calc_v2:08X}",
                    valid=(st_v1 == calc_v1 and st_v2 == calc_v2),
                    fixable=True,
                )
            )
        elif blk["kind"] == "crc32":
            calc_crc = zlib.crc32(mod_data[start:end]) & 0xFFFFFFFF
            st_crc = _read_int(mod_data, cs_addr, 4, order)
            results.append(
                ChecksumBlockResult(
                    plugin_id=f"auto_{idx}",
                    name=blk["name"],
                    algorithm=f"IEEE CRC32 ({order.value.upper()})",
                    start_address=start,
                    end_address=end,
                    checksum_address=cs_addr,
                    stored_value=f"0x{st_crc:08X}",
                    calculated_value=f"0x{calc_crc:08X}",
                    valid=(st_crc == calc_crc),
                    fixable=True,
                )
            )
        elif blk["kind"] == "sum32":
            prefix = "<" if order == ByteOrder.LOHI else ">"
            words = np.frombuffer(mod_data[start:end], dtype=f"{prefix}u2")
            calc_s = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
            st_s = _read_int(mod_data, cs_addr, 4, order)
            results.append(
                ChecksumBlockResult(
                    plugin_id=f"auto_{idx}",
                    name=blk["name"],
                    algorithm=f"Sum32 ({order.value.upper()})",
                    start_address=start,
                    end_address=end,
                    checksum_address=cs_addr,
                    stored_value=f"0x{st_s:08X}",
                    calculated_value=f"0x{calc_s:08X}",
                    valid=(st_s == calc_s),
                    fixable=True,
                )
            )

    # 2. User-configured custom checksum ranges
    for cfg in custom_ranges:
        width = _algo_byte_width(cfg.algorithm)
        if cfg.checksum_address < 0 or cfg.checksum_address + width > len(mod_data):
            continue
        calc = compute_custom_checksum(mod_data, cfg)
        stored = _read_int(mod_data, cfg.checksum_address, width, cfg.byte_order)
        fmt_hex = f"0x{{:0{width * 2}X}}"
        results.append(
            ChecksumBlockResult(
                plugin_id=cfg.id,
                name=cfg.name,
                algorithm=f"{cfg.algorithm.upper()} ({cfg.byte_order.value.upper()}, {cfg.complement})",
                start_address=cfg.start_address,
                end_address=cfg.end_address,
                checksum_address=cfg.checksum_address,
                stored_value=fmt_hex.format(stored),
                calculated_value=fmt_hex.format(calc),
                valid=(stored == calc),
                fixable=True,
            )
        )

    return results


def fix_all_checksums(
    mod_buf: bytearray,
    ori_data: bytes,
    custom_ranges: list[CustomChecksumRange],
) -> list[ChecksumBlockResult]:
    """Recalculate and write all auto-discovered and custom checksum blocks in-place."""
    # First update custom ranges (inner blocks first)
    for cfg in custom_ranges:
        width = _algo_byte_width(cfg.algorithm)
        if 0 <= cfg.checksum_address and cfg.checksum_address + width <= len(mod_buf):
            calc = compute_custom_checksum(bytes(mod_buf), cfg)
            _write_int(mod_buf, cfg.checksum_address, width, calc, cfg.byte_order)

    # Then update auto-discovered sector / full-flash checksums (sorted smallest span first so full-file CS runs last!)
    auto_blocks = sorted(auto_discover_ori_checksum_blocks(ori_data), key=lambda b: b["end"] - b["start"])
    for blk in auto_blocks:
        start, end, cs_addr = blk["start"], blk["end"], blk["cs_addr"]
        order: ByteOrder = blk["order"]
        if blk["kind"] == "bosch_complement32" and cs_addr + 8 <= len(mod_buf):
            prefix = "<" if order == ByteOrder.LOHI else ">"
            words = np.frombuffer(bytes(mod_buf[start:end]), dtype=f"{prefix}u2")
            calc_v1 = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
            calc_v2 = (~calc_v1) & 0xFFFFFFFF
            _write_int(mod_buf, cs_addr, 4, calc_v1, order)
            _write_int(mod_buf, cs_addr + 4, 4, calc_v2, order)
        elif blk["kind"] == "crc32" and cs_addr + 4 <= len(mod_buf):
            calc_crc = zlib.crc32(bytes(mod_buf[start:end])) & 0xFFFFFFFF
            _write_int(mod_buf, cs_addr, 4, calc_crc, order)
        elif blk["kind"] == "sum32" and cs_addr + 4 <= len(mod_buf):
            prefix = "<" if order == ByteOrder.LOHI else ">"
            words = np.frombuffer(bytes(mod_buf[start:end]), dtype=f"{prefix}u2")
            calc_s = int(np.sum(words, dtype=np.uint64)) & 0xFFFFFFFF
            _write_int(mod_buf, cs_addr, 4, calc_s, order)

    return verify_all_checksums(bytes(mod_buf), ori_data, custom_ranges)
