"""Checksum Preset Library for common ECU platforms.

Provides predefined CustomChecksumRange configurations for popular ECUs.
Each preset can be applied to a project to auto-configure sector checksums.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from .models import ByteOrder, CustomChecksumRange


class ChecksumPreset(BaseModel):
    """Preset definition for a common ECU checksum pattern."""

    id: str
    name: str
    ecu_platform: str
    description: str
    algorithm: Literal["sum8", "sum16", "sum32", "xor16", "crc16", "crc32"]
    byte_order: ByteOrder
    start_address: int
    end_address: int
    checksum_address: int
    complement: Literal["none", "ones", "twos"] = "none"
    applies_to: list[str] = Field(default_factory=list)  # HW/SW number patterns


# Preset library for common ECU platforms
CHECKSUM_PRESETS: list[ChecksumPreset] = [
    # Bosch EDC15 / ME7 / MED9 / MED17 (C167 architecture)
    ChecksumPreset(
        id="bosch_edc15_full",
        name="Bosch EDC15/ME7 Full Image Complement Sum32",
        ecu_platform="Bosch EDC15 / ME7 / MED9 / MED17 (C167)",
        description="Full flash image with 8-byte Bosch C167 complement pair (Sum32 + ~Sum32) at end-8. Algorithm: sum32, complement=ones produces ~Sum32.",
        algorithm="sum32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0x7FFF8,  # up to checksum pair
        checksum_address=0x7FFF8,  # Sum32 stored here, ~Sum32 at +4
        complement="ones",
        applies_to=["028101", "026120", "0261204", "0261206", "0261208"],
    ),
    ChecksumPreset(
        id="bosch_edc15_boot",
        name="Bosch EDC15 Boot Sector (0x0-0x10000)",
        ecu_platform="Bosch EDC15 / ME7",
        description="Boot sector checksum (often Sum32 at 0xFFFC). Addresses vary by flash size; adjust end_address for your ECU.",
        algorithm="sum32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0xFFFC,
        checksum_address=0xFFFC,
        complement="none",
    ),
    ChecksumPreset(
        id="bosch_edc15_cal1",
        name="Bosch EDC15 Calibration Sector 1 (0x20000-0x40000)",
        ecu_platform="Bosch EDC15 / ME7",
        description="First calibration sector checksum. Typical flash size 512KB: sector at 0x20000-0x3FFFC with CS at 0x3FFFC.",
        algorithm="sum32",
        byte_order=ByteOrder.LOHI,
        start_address=0x20000,
        end_address=0x3FFFC,
        checksum_address=0x3FFFC,
        complement="none",
    ),
    ChecksumPreset(
        id="bosch_edc15_cal2",
        name="Bosch EDC15 Calibration Sector 2 (0x40000-0x60000)",
        ecu_platform="Bosch EDC15 / ME7",
        description="Second calibration sector checksum.",
        algorithm="sum32",
        byte_order=ByteOrder.LOHI,
        start_address=0x40000,
        end_address=0x5FFFC,
        checksum_address=0x5FFFC,
        complement="none",
    ),

    # Bosch MED17 / MG1 (TriCore) - CRC32
    ChecksumPreset(
        id="bosch_med17_crc32_full",
        name="Bosch MED17/MG1 Full Image CRC32",
        ecu_platform="Bosch MED17 / MG1 (TriCore)",
        description="Full flash image with IEEE CRC32 at end-4. Flash size often 2MB or 4MB; adjust end_address.",
        algorithm="crc32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0x1FFFFC,
        checksum_address=0x1FFFFC,
        complement="none",
        applies_to=["0261208", "0261209", "0261206", "0261207", "026150"],
    ),
    ChecksumPreset(
        id="bosch_med17_boot_crc32",
        name="Bosch MED17 Boot Block CRC32",
        ecu_platform="Bosch MED17 / MG1 (TriCore)",
        description="Boot block CRC32. Typical boot at 0x0-0x20000 with CS at 0x1FFFC.",
        algorithm="crc32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0x1FFFC,
        checksum_address=0x1FFFC,
        complement="none",
    ),

    # Continental Simos (SH7058/SH7059) - Sum16 / CRC16
    ChecksumPreset(
        id="conti_simos_full_sum16",
        name="Continental Simos Full Image Sum16",
        ecu_platform="Continental Simos 12.x / 18.x (SH7058/SH7059)",
        description="Full flash Sum16 checksum. Flash sizes vary (1MB-2MB); adjust end_address. Typical CS at end-2.",
        algorithm="sum16",
        byte_order=ByteOrder.HILO,  # SH705x often Big-Endian
        start_address=0,
        end_address=0xFFFFE,
        checksum_address=0xFFFFE,
        complement="none",
        applies_to=["896", "A2C", "8966", "SIMOS"],
    ),
    ChecksumPreset(
        id="conti_simos_crc16",
        name="Continental Simos Block CRC16-CCITT",
        ecu_platform="Continental Simos / SID8xx (SH705x)",
        description="Block CRC16-CCITT (0x1021). Often used for individual sectors.",
        algorithm="crc16",
        byte_order=ByteOrder.HILO,
        start_address=0,
        end_address=0x1FFFE,
        checksum_address=0x1FFFE,
        complement="none",
    ),

    # Denso (SH7058/SH7059, RH850) - Big Endian
    ChecksumPreset(
        id="denso_full_sum16",
        name="Denso Full Image Sum16 (HiLo)",
        ecu_platform="Denso SH7058 / SH7059 / RH850 (Toyota, Mazda, Mitsubishi, Nissan)",
        description="Full flash Sum16 with Big-Endian (HiLo) byte order. Flash size typically 1MB-2MB; adjust end_address.",
        algorithm="sum16",
        byte_order=ByteOrder.HILO,
        start_address=0,
        end_address=0xFFFFE,
        checksum_address=0xFFFFE,
        complement="none",
        applies_to=["DENSO", "275", "276", "SH705", "RH850"],
    ),
    ChecksumPreset(
        id="denso_sector_crc16",
        name="Denso Sector CRC16-CCITT (HiLo)",
        ecu_platform="Denso SH7058 / SH7059",
        description="Individual sector CRC16-CCITT with Big-Endian.",
        algorithm="crc16",
        byte_order=ByteOrder.HILO,
        start_address=0,
        end_address=0x1FFFE,
        checksum_address=0x1FFFE,
        complement="none",
    ),

    # Delphi / Continental DCM (VAG TDI)
    ChecksumPreset(
        id="delphi_dcm6_crc32",
        name="Delphi DCM6.x Full Image CRC32",
        ecu_platform="Delphi DCM6.2V / DCM6.2X (VAG 2.0 TDI, 3.0 TDI)",
        description="Full flash IEEE CRC32. Flash typically 1MB. CS at end-4.",
        algorithm="crc32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0xFFFFC,
        checksum_address=0xFFFFC,
        complement="none",
        applies_to=["DELPHI", "DCM6", "DCM3"],
    ),

    # Siemens / Continental SID (Gasoline) - CRC32
    ChecksumPreset(
        id="siemens_sid_crc32",
        name="Siemens/Continental SID Full Image CRC32",
        ecu_platform="Siemens SID8xx / Continental SID2xx (Gasoline Direct Injection)",
        description="Full flash CRC32. Flash often 1MB-2MB.",
        algorithm="crc32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0x1FFFFC,
        checksum_address=0x1FFFFC,
        complement="none",
        applies_to=["SID", "5WS", "A2C"],
    ),

    # Generic common patterns
    ChecksumPreset(
        id="generic_sum32_full",
        name="Generic Full Image Sum32 (LoHi)",
        ecu_platform="Generic (Little Endian)",
        description="Full binary modular Sum32. Adjust end_address to your flash size minus 4.",
        algorithm="sum32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0xFFFFC,
        checksum_address=0xFFFFC,
        complement="none",
    ),
    ChecksumPreset(
        id="generic_crc32_full",
        name="Generic Full Image CRC32 (LoHi)",
        ecu_platform="Generic (Little Endian)",
        description="Full binary IEEE CRC32. Adjust end_address to your flash size minus 4.",
        algorithm="crc32",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0xFFFFC,
        checksum_address=0xFFFFC,
        complement="none",
    ),
    ChecksumPreset(
        id="generic_sum16_full",
        name="Generic Full Image Sum16 (LoHi)",
        ecu_platform="Generic (Little Endian)",
        description="Full binary modular Sum16. Adjust end_address to your flash size minus 2.",
        algorithm="sum16",
        byte_order=ByteOrder.LOHI,
        start_address=0,
        end_address=0xFFFFE,
        checksum_address=0xFFFFE,
        complement="none",
    ),
]


def get_all_presets() -> list[ChecksumPreset]:
    """Return all defined checksum presets."""
    return CHECKSUM_PRESETS


def get_preset_by_id(preset_id: str) -> ChecksumPreset | None:
    """Find a preset by its ID."""
    for p in CHECKSUM_PRESETS:
        if p.id == preset_id:
            return p
    return None


def match_presets_to_ecu(hw_number: str, sw_number: str, part_number: str = "") -> list[ChecksumPreset]:
    """Return presets whose `applies_to` patterns match the given ECU identifiers."""
    haystack = " ".join(filter(None, [hw_number.upper(), sw_number.upper(), part_number.upper()]))
    matched = []
    for p in CHECKSUM_PRESETS:
        for pattern in p.applies_to:
            if pattern.upper() in haystack:
                matched.append(p)
                break
    return matched


def preset_to_custom_range(preset: ChecksumPreset, project_id: str | None = None) -> CustomChecksumRange:
    """Convert a preset to a CustomChecksumRange ready for project insertion.

    Note: Addresses are template values and may need adjustment for specific firmware sizes.
    """
    import uuid
    return CustomChecksumRange(
        id=f"preset_{preset.id}_{uuid.uuid4().hex[:6]}",
        name=f"[Preset] {preset.name}",
        algorithm=preset.algorithm,
        byte_order=preset.byte_order,
        start_address=preset.start_address,
        end_address=preset.end_address,
        checksum_address=preset.checksum_address,
        complement=preset.complement,
    )
