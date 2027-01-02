import type { DispatchResult } from './transport';

/**
 * Writes raw ESC/POS to a named Windows print queue through winspool, compiled at run time.
 * The queue name and file arrive in environment variables, never inside the script.
 * The source must hold no backslashes, backticks or template expressions.
 */
const HELPER_SOURCE = `
using System;
using System.Runtime.InteropServices;

public static class FloRawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private class DOCINFO {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PRINTER_INFO_2 {
        public IntPtr pServerName;
        public IntPtr pPrinterName;
        public IntPtr pShareName;
        public IntPtr pPortName;
        public IntPtr pDriverName;
        public IntPtr pComment;
        public IntPtr pLocation;
        public IntPtr pDevMode;
        public IntPtr pSepFile;
        public IntPtr pPrintProcessor;
        public IntPtr pDatatype;
        public IntPtr pParameters;
        public IntPtr pSecurityDescriptor;
        public uint Attributes;
        public uint Priority;
        public uint DefaultPriority;
        public uint StartTime;
        public uint UntilTime;
        public uint Status;
        public uint cJobs;
        public uint AveragePPM;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool OpenPrinter(string pPrinterName, out IntPtr phPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "GetPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool GetPrinter(IntPtr hPrinter, int Level, IntPtr pPrinter, uint cbBuf, out uint pcbNeeded);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint StartDocPrinter(IntPtr hPrinter, int Level, [In] DOCINFO pDocInfo);

    [DllImport("winspool.drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
    private static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, int dwCount, out int dwWritten);

    private const uint PRINTER_ATTRIBUTE_WORK_OFFLINE = 0x00000400;

    private static string DescribeBlockingState(uint status, uint attributes) {
        // Physical faults first: they are the more useful message.
        if ((status & 0x00000010) != 0) return "printer is out of paper";
        if ((status & 0x00000008) != 0) return "printer has a paper jam";
        if ((status & 0x00400000) != 0) return "printer cover is open";
        if ((attributes & PRINTER_ATTRIBUTE_WORK_OFFLINE) != 0) return "printer is set to 'Use Printer Offline' in Windows";
        if ((status & 0x00000080) != 0) return "printer is offline";
        if ((status & 0x00001000) != 0) return "printer is not available";
        if ((status & 0x00100000) != 0) return "printer needs attention";
        // The generic error flag (0x2) is not checked: Windows still prints with it set.
        return null;
    }

    // OpenPrinter succeeds against the queue even when the device is unplugged, so refuse
    // on offline or fault flags rather than spool silently and report success.
    private static void EnsureReady(IntPtr hPrinter) {
        uint needed = 0;
        GetPrinter(hPrinter, 2, IntPtr.Zero, 0, out needed);
        if (needed == 0) return;

        IntPtr buf = Marshal.AllocHGlobal((int)needed);
        try {
            uint unused = 0;
            if (!GetPrinter(hPrinter, 2, buf, needed, out unused)) return;
            PRINTER_INFO_2 info = (PRINTER_INFO_2)Marshal.PtrToStructure(buf, typeof(PRINTER_INFO_2));
            string problem = DescribeBlockingState(info.Status, info.Attributes);
            if (problem != null) throw new Exception(problem);
        } finally {
            Marshal.FreeHGlobal(buf);
        }
    }

    public static uint SendRaw(string printerName, byte[] bytes) {
        IntPtr hPrinter = IntPtr.Zero;
        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
            throw new Exception("cannot open printer '" + printerName + "' (Win32 error " + Marshal.GetLastWin32Error() + ")");

        try {
            EnsureReady(hPrinter);

            DOCINFO docInfo = new DOCINFO();
            docInfo.pDocName = "FloSalon Receipt";
            docInfo.pDataType = "RAW";

            uint jobId = StartDocPrinter(hPrinter, 1, docInfo);
            if (jobId == 0)
                throw new Exception("StartDocPrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");

            try {
                if (!StartPagePrinter(hPrinter))
                    throw new Exception("StartPagePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");

                int written = 0;
                if (!WritePrinter(hPrinter, bytes, bytes.Length, out written))
                    throw new Exception("WritePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");
                if (written != bytes.Length)
                    throw new Exception("WritePrinter accepted " + written + " of " + bytes.Length + " bytes");

                EndPagePrinter(hPrinter);
            } finally {
                EndDocPrinter(hPrinter);
            }

            return jobId;
        } finally {
            ClosePrinter(hPrinter);
        }
    }
}
`;

export const WINSPOOL_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
${HELPER_SOURCE}
'@
  $bytes = [System.IO.File]::ReadAllBytes($env:FLO_PRINT_FILE)
  $jobId = [FloRawPrinter]::SendRaw($env:FLO_PRINTER_NAME, $bytes)
  Write-Output ('FLO_JOB_ID=' + $jobId)
  exit 0
} catch {
  $problem = $_.Exception.Message
  # Best effort: a refused job may go straight to the queue's TCP/IP port.
  try {
    $portName = (Get-CimInstance -ClassName Win32_Printer -Property Name,PortName |
      Where-Object { $_.Name -eq $env:FLO_PRINTER_NAME } | Select-Object -First 1).PortName
    $tcpPort = Get-CimInstance -ClassName Win32_TCPIPPrinterPort -Property Name,HostAddress,PortNumber,Protocol,SNMPEnabled |
      Where-Object { $_.Name -eq $portName } | Select-Object -First 1 HostAddress,PortNumber,Protocol,SNMPEnabled
    if ($tcpPort) { Write-Output ('FLO_PRINTER_PORT=' + ($tcpPort | ConvertTo-Json -Compress)) }
  } catch { }
  [Console]::Error.WriteLine($problem)
  [Console]::Error.Flush()
  exit 1
}
`;

export interface WindowsTcpPort {
  host: string;
  port: number;
  /** 1 = RAW, 2 = LPR. */
  protocol: number;
  snmpEnabled: boolean;
}

export function parseWindowsTcpPort(stdout: unknown): WindowsTcpPort | undefined {
  const line = /^FLO_PRINTER_PORT=(.*)$/m.exec(String(stdout ?? ''))?.[1];
  try {
    const raw = JSON.parse(line ?? '');
    const host = String(raw.HostAddress ?? '').trim();
    const port = Number(raw.PortNumber);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
    return { host, port, protocol: Number(raw.Protocol), snmpEnabled: raw.SNMPEnabled === true };
  } catch {
    return undefined;
  }
}

/** Refusals raised before the job reaches the spooler, so printing directly cannot print it twice. */
const PRE_SPOOL_REFUSALS = ["printer is set to 'Use Printer Offline' in Windows", 'printer is offline', 'printer is not available'];

/**
 * Windows calls some working network printers offline (its SNMP status). For such a refusal the bytes go
 * once to the queue's own RAW port. Otherwise, or when that fails, the queue's error stands.
 */
export async function bypassWindowsQueue(
  failure: DispatchResult, stderr: string, stdout: unknown, data: Buffer,
  print: (host: string, port: number, data: Buffer) => Promise<DispatchResult>,
): Promise<DispatchResult> {
  // PowerShell wraps the message in a localized `Exception calling ...: "<message>"` line.
  const text = stderr.trim();
  const tcp = parseWindowsTcpPort(stdout);
  if (!tcp || !PRE_SPOOL_REFUSALS.some((refusal) => text === refusal || text.endsWith(`"${refusal}"`))) return failure;
  if (tcp.protocol === 1) {
    const direct = await print(tcp.host, tcp.port, data);
    if (direct.ok) {
      console.log(`[Printer] Windows refused the job; printed straight to ${tcp.host}:${tcp.port}`);
      return direct;
    }
  }
  return tcp.snmpEnabled ? { ...failure, detail: `${failure.detail} (SNMP status is enabled on this printer port)` } : failure;
}
