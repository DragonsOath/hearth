/**
 * smartctl 7.4 answers (--json=c -a), for Drive Health's tests. USB_HIDDEN and NVME are real
 * answers from a home server (serial numbers replaced): three hard drives in a JMicron multi-bay
 * USB enclosure that passes on the drive's own pass/fail check but blanks every figure, and a
 * Crucial NVMe drive. The others follow smartctl's documented JSON for SATA, a USB bridge that
 * passes SMART through (SAT), and a drive that is failing.
 */

const attr = (
  id: number,
  name: string,
  value: number,
  worst: number,
  thresh: number,
  raw: number,
  whenFailed = "",
) => ({
  id,
  name,
  value,
  worst,
  thresh,
  when_failed: whenFailed,
  flags: { value: 0x33, string: "PO--CK ", prefailure: true, updated_online: true },
  raw: { value: raw, string: String(raw) },
});

const selfTests = (rows: { type: string; status: string; passed: boolean; hours: number }[]) => ({
  standard: {
    revision: 1,
    table: rows.map((r) => ({
      type: { value: r.type === "Extended offline" ? 2 : 1, string: r.type },
      status: { value: r.passed ? 0 : 121, string: r.status, passed: r.passed },
      lifetime_hours: r.hours,
    })),
    count: rows.length,
    error_count_total: rows.filter((r) => !r.passed).length,
    error_count_outdated: 0,
  },
});

/** A JMicron enclosure (152d:0567): the drive answers, its figures come back blank. */
export const USB_HIDDEN = {
  json_format_version: [1, 0],
  smartctl: {
    version: [7, 4],
    pre_release: false,
    svn_revision: "5530",
    build_info: "(local build)",
    argv: ["smartctl", "--json=c", "-a", "-n", "standby,0", "/dev/sda"],
    drive_database_version: {
      string: "7.3/5528",
    },
    exit_status: 0,
  },
  device: {
    name: "/dev/sda",
    info_name: "/dev/sda [SAT]",
    type: "sat",
    protocol: "ATA",
  },
  model_name: "ST22000NT001-3LS101",
  serial_number: "ZX000001",
  firmware_version: "1000",
  user_capacity: {
    blocks: 42970644480,
    bytes: 22000969973760,
  },
  logical_block_size: 512,
  physical_block_size: 512,
  trim: {
    supported: false,
  },
  in_smartctl_database: false,
  ata_version: {
    string: "ATA/ATAPI-7 (minor revision not indicated)",
    major_value: 240,
    minor_value: 0,
  },
  smart_support: {
    available: true,
    enabled: true,
  },
  smart_status: {
    passed: true,
  },
  ata_smart_data: {
    offline_data_collection: {
      status: {
        value: 0,
        string: "was never started",
      },
      completion_seconds: 0,
    },
    capabilities: {
      values: [0, 0],
      error_logging_supported: false,
      gp_logging_supported: false,
    },
  },
};

/** A Crucial P310 NVMe drive in good health (its self-test log is not supported: exit status 4). */
export const NVME = {
  json_format_version: [1, 0],
  smartctl: {
    version: [7, 4],
    pre_release: false,
    svn_revision: "5530",
    build_info: "(local build)",
    argv: ["smartctl", "--json=c", "-a", "-n", "standby,0", "/dev/nvme0n1"],
    messages: [
      {
        string: "Read Self-test Log failed: Invalid Field in Command (0x002)",
        severity: "error",
      },
    ],
    exit_status: 4,
  },
  device: {
    name: "/dev/nvme0n1",
    info_name: "/dev/nvme0n1",
    type: "nvme",
    protocol: "NVMe",
  },
  model_name: "CT2000P310SSD8",
  serial_number: "2500000AA001",
  firmware_version: "V8CR001",
  nvme_pci_vendor: {
    id: 49321,
    subsystem_id: 49321,
  },
  nvme_controller_id: 0,
  nvme_version: {
    string: "1.4",
    value: 66560,
  },
  nvme_number_of_namespaces: 1,
  nvme_namespaces: [
    {
      id: 1,
      size: {
        blocks: 3907029168,
        bytes: 2000398934016,
      },
      capacity: {
        blocks: 3907029168,
        bytes: 2000398934016,
      },
      utilization: {
        blocks: 3907029168,
        bytes: 2000398934016,
      },
      formatted_lba_size: 512,
      eui64: {
        oui: 41077,
        ext_id: 1,
      },
    },
  ],
  user_capacity: {
    blocks: 3907029168,
    bytes: 2000398934016,
  },
  logical_block_size: 512,
  smart_support: {
    available: true,
    enabled: true,
  },
  smart_status: {
    passed: true,
    nvme: {
      value: 0,
    },
  },
  nvme_smart_health_information_log: {
    critical_warning: 0,
    temperature: 24,
    available_spare: 100,
    available_spare_threshold: 5,
    percentage_used: 1,
    data_units_read: 12438691,
    data_units_written: 13775043,
    host_reads: 458460658,
    host_writes: 221073036,
    controller_busy_time: 128,
    power_cycles: 1955,
    power_on_hours: 7372,
    unsafe_shutdowns: 35,
    media_errors: 0,
    num_err_log_entries: 0,
    warning_temp_time: 0,
    critical_comp_time: 0,
    temperature_sensors: [24],
  },
  temperature: {
    current: 24,
  },
  power_cycle_count: 1955,
  power_on_time: {
    hours: 7372,
  },
  nvme_error_information_log: {
    size: 255,
    read: 16,
    unread: 0,
  },
};

/** A WD Red on SATA, healthy, with its last self-tests. */
export const SATA_HEALTHY = {
  smartctl: { version: [7, 4], exit_status: 0 },
  device: { name: "/dev/sdb", info_name: "/dev/sdb [SAT]", type: "sat", protocol: "ATA" },
  model_family: "Western Digital Red",
  model_name: "WDC WD40EFRX-68N32N0",
  serial_number: "WD-WCC7K0000002",
  firmware_version: "82.00A82",
  user_capacity: { blocks: 7814037168, bytes: 4000787030016 },
  rotation_rate: 5400,
  smart_support: { available: true, enabled: true },
  smart_status: { passed: true },
  ata_smart_data: {
    offline_data_collection: { status: { value: 0, string: "was never started" } },
    self_test: { status: { value: 0, string: "completed without error", passed: true } },
    capabilities: { values: [123, 3], error_logging_supported: true, gp_logging_supported: true },
  },
  ata_smart_attributes: {
    revision: 16,
    table: [
      attr(1, "Raw_Read_Error_Rate", 200, 200, 51, 0),
      attr(3, "Spin_Up_Time", 175, 172, 21, 6225),
      attr(4, "Start_Stop_Count", 100, 100, 0, 412),
      attr(5, "Reallocated_Sector_Ct", 200, 200, 140, 0),
      attr(9, "Power_On_Hours", 51, 51, 0, 36_210),
      attr(12, "Power_Cycle_Count", 100, 100, 0, 398),
      attr(194, "Temperature_Celsius", 116, 101, 0, 36),
      attr(196, "Reallocated_Event_Count", 200, 200, 0, 0),
      attr(197, "Current_Pending_Sector", 200, 200, 0, 0),
      attr(198, "Offline_Uncorrectable", 100, 253, 0, 0),
      attr(199, "UDMA_CRC_Error_Count", 200, 200, 0, 0),
    ],
  },
  power_on_time: { hours: 36_210 },
  power_cycle_count: 398,
  temperature: { current: 36 },
  ata_smart_self_test_log: selfTests([
    { type: "Short offline", status: "Completed without error", passed: true, hours: 36_190 },
    { type: "Extended offline", status: "Completed without error", passed: true, hours: 35_000 },
  ]),
};

/**
 * A Seagate in a USB enclosure that passes SMART through (an ASMedia bridge, SAT), with cable
 * (CRC) errors and Seagate's packed raw values (temperature and power-on hours carry extra bytes).
 */
export const USB_SAT = {
  smartctl: { version: [7, 4], exit_status: 0 },
  device: { name: "/dev/sdc", info_name: "/dev/sdc [SAT]", type: "sat", protocol: "ATA" },
  model_name: "ST8000DM004-2U9188",
  serial_number: "ZR000003",
  firmware_version: "0001",
  user_capacity: { blocks: 15628053168, bytes: 8001563222016 },
  rotation_rate: 5425,
  smart_support: { available: true, enabled: true },
  smart_status: { passed: true },
  ata_smart_data: {
    self_test: { status: { value: 0, string: "completed without error", passed: true } },
    capabilities: { values: [115, 3], error_logging_supported: true, gp_logging_supported: true },
  },
  ata_smart_attributes: {
    revision: 10,
    table: [
      attr(5, "Reallocated_Sector_Ct", 100, 100, 10, 0),
      attr(9, "Power_On_Hours", 85, 85, 0, 0x0b0000003421),
      attr(12, "Power_Cycle_Count", 100, 100, 20, 77),
      attr(187, "Reported_Uncorrect", 100, 100, 0, 0),
      attr(188, "Command_Timeout", 100, 100, 0, 0),
      attr(194, "Temperature_Celsius", 41, 55, 0, 0x1600000029),
      attr(197, "Current_Pending_Sector", 100, 100, 0, 0),
      attr(198, "Offline_Uncorrectable", 100, 100, 0, 0),
      attr(199, "UDMA_CRC_Error_Count", 200, 200, 0, 12),
    ],
  },
  power_on_time: { hours: 13_345 },
  power_cycle_count: 77,
  temperature: { current: 41 },
};

/** A drive on its way out: bad spots found and waiting, a failed self-test, its own check still PASSED. */
export const SATA_FAILING = {
  smartctl: { version: [7, 4], exit_status: 192 },
  device: { name: "/dev/sdd", info_name: "/dev/sdd", type: "sat", protocol: "ATA" },
  model_name: "TOSHIBA HDWD130",
  serial_number: "X000004",
  firmware_version: "MX6OACF0",
  user_capacity: { blocks: 5860533168, bytes: 3000592982016 },
  rotation_rate: 7200,
  smart_support: { available: true, enabled: true },
  smart_status: { passed: true },
  ata_smart_data: {
    self_test: {
      status: {
        value: 121,
        string: "completed with read failure",
        passed: false,
        remaining_percent: 90,
      },
    },
    capabilities: { values: [91, 3], error_logging_supported: true, gp_logging_supported: true },
  },
  ata_smart_attributes: {
    revision: 16,
    table: [
      attr(5, "Reallocated_Sector_Ct", 98, 98, 50, 248),
      attr(9, "Power_On_Hours", 33, 33, 0, 47_010),
      attr(187, "Reported_Uncorrect", 1, 1, 0, 340),
      attr(194, "Temperature_Celsius", 100, 100, 0, 46),
      attr(196, "Reallocated_Event_Count", 100, 100, 0, 31),
      attr(197, "Current_Pending_Sector", 100, 100, 0, 16),
      attr(198, "Offline_Uncorrectable", 100, 100, 0, 16),
      attr(199, "UDMA_CRC_Error_Count", 200, 200, 0, 0),
    ],
  },
  power_on_time: { hours: 47_010 },
  power_cycle_count: 1_204,
  temperature: { current: 46 },
  ata_smart_self_test_log: selfTests([
    { type: "Short offline", status: "Completed: read failure", passed: false, hours: 47_002 },
    { type: "Short offline", status: "Completed without error", passed: true, hours: 46_100 },
  ]),
};

/** A drive whose own check says FAILED (an attribute below its threshold now). */
export const SATA_FAILED = {
  ...SATA_FAILING,
  smart_status: { passed: false },
  ata_smart_attributes: {
    revision: 16,
    table: [
      attr(5, "Reallocated_Sector_Ct", 3, 3, 36, 3_912, "now"),
      attr(9, "Power_On_Hours", 33, 33, 0, 47_100),
      attr(197, "Current_Pending_Sector", 100, 100, 0, 88),
    ],
  },
};

/** An asleep drive, left asleep. */
export const ASLEEP = {
  smartctl: {
    version: [7, 4],
    messages: [{ string: "Device is in STANDBY mode, exit(0)", severity: "information" }],
    exit_status: 0,
  },
  device: { name: "/dev/sde", info_name: "/dev/sde [SAT]", type: "sat", protocol: "ATA" },
};

/** lsblk -J -d -b for the machine above. */
export const LSBLK = {
  blockdevices: [
    {
      name: "loop0",
      type: "loop",
      tran: null,
      size: 4096,
      model: null,
      serial: null,
      rota: false,
      rm: false,
    },
    {
      name: "sda",
      type: "disk",
      tran: "usb",
      size: 22000969973760,
      model: "ST22000NT001-3LS101",
      serial: "ZX000001",
      rota: true,
      rm: false,
    },
    {
      name: "sdb",
      type: "disk",
      tran: "sata",
      size: 4000787030016,
      model: "WDC WD40EFRX-68N32N0",
      serial: "WD-WCC7K0000002",
      rota: true,
      rm: false,
    },
    {
      name: "sdc",
      type: "disk",
      tran: "usb",
      size: 8001563222016,
      model: "ST8000DM004-2U9188",
      serial: "ZR000003",
      rota: true,
      rm: false,
    },
    {
      name: "nvme0n1",
      type: "disk",
      tran: "nvme",
      size: 2000398934016,
      model: "CT2000P310SSD8",
      serial: "2500000AA001",
      rota: false,
      rm: false,
    },
    {
      name: "sr0",
      type: "rom",
      tran: "sata",
      size: 1073741312,
      model: "DVD",
      serial: null,
      rota: true,
      rm: true,
    },
  ],
};
