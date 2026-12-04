using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
// Native Messaging host with one job: start the tray app. MIDI data never passes through it.
class Launcher {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved, desktop, title;
    public int x, y, xSize, ySize, xChars, yChars, fill, flags;
    public short show, reservedSize; public IntPtr reservedData, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes,
    bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  const uint BreakawayFromJob = 0x01000000, NewProcessGroup = 0x00000200;
  static string Quote(string value) { return "\"" + value + "\""; }
  static bool Start(string[] lines, uint flags) {
    var command = new StringBuilder(Quote(lines[0]));
    for (int i = 1; i < lines.Length; i++) command.Append(' ').Append(Quote(lines[i]));
    var startup = new StartupInfo(); startup.cb = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInfo process;
    // Handles are not inherited, so the app cannot write into the browser's message pipe.
    if (!CreateProcess(lines[0], command, IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, null, ref startup, out process)) return false;
    CloseHandle(process.thread); CloseHandle(process.process); return true;
  }
  static int Main() {
    bool started = false;
    try {
      string[] lines = File.ReadAllLines(System.Reflection.Assembly.GetExecutingAssembly().Location + ".settings", Encoding.UTF8);
      Environment.SetEnvironmentVariable("ELECTRON_RUN_AS_NODE", null);
      // Browsers run hosts in a job object; the app must outlive it.
      started = Start(lines, BreakawayFromJob | NewProcessGroup) || Start(lines, NewProcessGroup);
    } catch (Exception error) { Console.Error.WriteLine(error.Message); }
    byte[] reply = Encoding.UTF8.GetBytes(started ? "{\"started\":true}" : "{\"started\":false}");
    using (var output = Console.OpenStandardOutput()) {
      output.Write(BitConverter.GetBytes(reply.Length), 0, 4); output.Write(reply, 0, reply.Length); output.Flush();
    }
    return started ? 0 : 1;
  }
}
