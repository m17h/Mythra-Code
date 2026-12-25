# What the update drill needs from Windows, one action per run (app.mjs starts it). It only looks at
# processes whose program is in one of the given folders, and at their windows, never at anything else.
param(
  [Parameter(Mandatory)] [string] $Action,
  [string] $Folders,
  [string] $Command,
  [string] $Title,
  [string] $Button,
  [string] $Tick,
  [string] $File,
  [string] $AppId,
  [int] $Port
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -ReferencedAssemblies System.Drawing @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;

public class Window { public long Handle; public uint ProcessId; public string Class; public string Title; }

// What Windows' volume mixer knows: which process plays, and how loud. Only the methods used here have
// their real signatures; the others hold their place in the table.
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceEnumerator { }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDeviceEnumerator { void EnumAudioEndpoints(); [PreserveSig] int GetDefault(int flow, int role, out IDevice device); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDevice { void Activate(ref Guid type, int context, IntPtr options, [MarshalAs(UnmanagedType.IUnknown)] out object made); }
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessionManager { void GetControl(); void GetVolume(); void GetSessions(out ISessions sessions); }
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessions { void GetCount(out int count); void GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session); }
[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISession {
  void GetState(); void GetName(); void SetName(); void GetIcon(); void SetIcon(); void GetGroup(); void SetGroup();
  void Register(); void Unregister(); void GetId(); void GetInstanceId();
  [PreserveSig] int GetProcessId(out uint pid);
}
[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMeter { void GetPeak(out float peak); }

public static class Sound {
  // The meters of these processes on the default output. Null when this PC has no output.
  static List<IMeter> Meters(HashSet<uint> pids) {
    IDevice device;
    if (((IDeviceEnumerator)new DeviceEnumerator()).GetDefault(0, 1, out device) != 0) return null;
    var type = typeof(ISessionManager).GUID;
    object manager;
    device.Activate(ref type, 23, IntPtr.Zero, out manager);
    ISessions sessions;
    ((ISessionManager)manager).GetSessions(out sessions);
    int count;
    sessions.GetCount(out count);
    var meters = new List<IMeter>();
    for (int i = 0; i < count; i++) {
      object session;
      sessions.GetSession(i, out session);
      uint pid;
      if (((ISession)session).GetProcessId(out pid) >= 0 && pids.Contains(pid)) meters.Add((IMeter)session);
    }
    return meters;
  }

  // The loudest these processes get in `wait` ms, in thousandths; -1 without an output.
  public static int Loudest(HashSet<uint> pids, int wait) {
    var until = DateTime.UtcNow.AddMilliseconds(wait);
    var meters = Meters(pids);
    float loudest = 0;
    while (DateTime.UtcNow < until) {
      foreach (var meter in meters ?? new List<IMeter>()) {
        float peak;
        meter.GetPeak(out peak);
        loudest = Math.Max(loudest, peak);
      }
      System.Threading.Thread.Sleep(20);
    }
    return meters == null ? -1 : (int)Math.Ceiling(loudest * 1000);
  }
}

public static class Screen {
  delegate bool Each(IntPtr window, IntPtr extra);
  struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

  public static List<Window> Of(HashSet<uint> pids) {
    var found = new List<Window>();
    EnumWindows((window, _) => {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pids.Contains(pid) && IsWindowVisible(window)) {
        var type = new StringBuilder(256);
        var title = new StringBuilder(512);
        GetClassName(window, type, 256);
        GetWindowText(window, title, 512);
        found.Add(new Window { Handle = (long)window, ProcessId = pid, Class = type.ToString(), Title = title.ToString() });
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  // Presses a task dialog's button (TDM_CLICK_BUTTON).
  public static void Press(long dialog, int button) {
    PostMessage((IntPtr)dialog, 0x466, (IntPtr)button, IntPtr.Zero);
  }

  // Presses a button that's a window of its own (WM_COMMAND), as setup's are.
  public static void Click(long button) {
    PostMessage(GetParent((IntPtr)button), 0x111, (IntPtr)GetDlgCtrlID((IntPtr)button), (IntPtr)button);
  }

  // Ticks such a box (BM_SETCHECK).
  public static void Tick(long box) {
    PostMessage((IntPtr)box, 0xF1, (IntPtr)1, IntPtr.Zero);
  }

  // The window's own pixels, wherever it is: nothing else on the screen is in the picture. Null when it
  // has just closed, as one whose web view crashed does before the app opens the next (PLATFORM-021).
  static Bitmap Picture(long handle) {
    SetThreadDpiAwarenessContext((IntPtr)(-4));
    Rect r;
    if (!GetWindowRect((IntPtr)handle, out r) || r.Right <= r.Left || r.Bottom <= r.Top) return null;
    var bitmap = new Bitmap(r.Right - r.Left, r.Bottom - r.Top);
    using (var graphics = Graphics.FromImage(bitmap)) {
      var dc = graphics.GetHdc();
      PrintWindow((IntPtr)handle, dc, 2);
      graphics.ReleaseHdc(dc);
    }
    return bitmap;
  }

  public static void Capture(long handle, string file) {
    using (var bitmap = Picture(handle)) if (bitmap != null) bitmap.Save(file, System.Drawing.Imaging.ImageFormat.Png);
  }

  static bool Differ(Color a, Color b) {
    return Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B) > 24;
  }

  // Two pictures, `wait` ms apart, of the middle of the window (the buttons in its corner are there
  // even when the page is blank). In thousandths of it: what isn't the background, which is its most
  // common colour, and what changed in between. Last, how loud `players` got meanwhile. Saves the second.
  // Null when the window closed.
  public static int[] Look(long handle, int wait, string file, HashSet<uint> players) {
    using (var first = Picture(handle)) {
      var sound = Sound.Loudest(players, wait);
      using (var second = Picture(handle)) {
        if (first == null || second == null) return null;
        if (file != null) second.Save(file, System.Drawing.Imaging.ImageFormat.Png);
        var colours = new Dictionary<int, int>();
        var points = new List<Color[]>();
        for (int y = second.Height / 8; y < second.Height * 7 / 8; y += 2)
          for (int x = second.Width / 8; x < second.Width * 7 / 8; x += 2) {
            if (x >= first.Width || y >= first.Height) continue;
            var now = second.GetPixel(x, y);
            points.Add(new[] { first.GetPixel(x, y), now });
            int n;
            colours.TryGetValue(now.ToArgb(), out n);
            colours[now.ToArgb()] = n + 1;
          }
        int most = 0, ground = 0, drawn = 0, moved = 0;
        foreach (var c in colours) if (c.Value > most) { most = c.Value; ground = c.Key; }
        foreach (var p in points) {
          if (Differ(p[1], Color.FromArgb(ground))) drawn++;
          if (Differ(p[0], p[1])) moved++;
        }
        var all = Math.Max(1, points.Count);
        return new[] { drawn * 1000 / all, moved * 1000 / all, sound };
      }
    }
  }

  public static bool InFront(long handle) { return GetForegroundWindow() == (IntPtr)handle; }
}
'@

# "-File" can't take a list, so the folders come as one string; "|" can't be in a path.
$patterns = @($Folders -split '\|' | Where-Object { $_ } | ForEach-Object { "$_\*" })
$processes = @(Get-CimInstance Win32_Process | Where-Object {
  $path = $_.ExecutablePath
  $path -and @($patterns | Where-Object { $path -like $_ }).Count
})
$pids = [Collections.Generic.HashSet[uint32]]::new()
$processes | ForEach-Object { [void] $pids.Add($_.ProcessId) }

# Every running process by its ID.
function Get-AllProcesses {
  $all = @{}
  Get-CimInstance Win32_Process | ForEach-Object { $all[[uint32] $_.ProcessId] = $_ }
  $all
}

# Whether a process is the app or something it started. The web view's helpers (network, audio) are two
# levels below the app.
function Test-Ours($Process, $All) {
  $above = $Process
  foreach ($level in 1..3) { if ($above -and !$pids.Contains($above.ProcessId)) { $above = $All[$above.ParentProcessId] } }
  $above -and $pids.Contains($above.ProcessId)
}

# What a window shows, as UI Automation has it. Nothing when it has just closed.
function Read-Parts([long] $Handle) {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  try {
    $element = [Windows.Automation.AutomationElement]::FromHandle([IntPtr] $Handle)
    $all = [Windows.Automation.Condition]::TrueCondition
    @($element.FindAll([Windows.Automation.TreeScope]::Descendants, $all) | ForEach-Object {
      $now = $_.Current
      @{ id = $now.AutomationId; name = $now.Name; class = $now.ClassName; handle = $now.NativeWindowHandle; enabled = $now.IsEnabled }
    })
  } catch [Windows.Automation.ElementNotAvailableException] { }
}

switch ($Action) {
  # The processes, each with its windows.
  'list' {
    $windows = [Screen]::Of($pids)
    ConvertTo-Json -Depth 4 -Compress @($processes | ForEach-Object {
      $process = $_
      @{
        pid = $process.ProcessId
        path = $process.ExecutablePath
        version = (Get-Item -LiteralPath $process.ExecutablePath).VersionInfo.ProductVersion
        started = $process.CreationDate.ToUniversalTime().ToString('o')
        windows = @($windows | Where-Object { $_.ProcessId -eq $process.ProcessId } |
          ForEach-Object { @{ handle = $_.Handle; class = $_.Class; title = $_.Title } })
      }
    })
  }
  # The programs connected to a local port, if they're the app or something it started: its web view.
  'clients' {
    $all = Get-AllProcesses
    $open = Get-NetTCPConnection -State Established -RemoteAddress 127.0.0.1 -RemotePort $Port -ErrorAction SilentlyContinue
    $names = $open.OwningProcess | Sort-Object -Unique | ForEach-Object {
      $process = $all[[uint32] $_]
      if (Test-Ours $process $all) { $process.Name }
    }
    ConvertTo-Json -Compress @($names)
  }
  # Starts a command as the user would have: outside the drill's own process tree, in their session.
  'start' {
    $hidden = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16] 0 }
    $made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
      CommandLine = $Command; CurrentDirectory = $env:USERPROFILE; ProcessStartupInformation = $hidden
    }
    if ($made.ReturnValue -ne 0) { throw "Win32_Process.Create answered $($made.ReturnValue)" }
  }
  # What an open message box says and offers. With -Button, presses that one. Every box of the shell's
  # is a task dialog, which UI Automation knows by these IDs; it doesn't always call a button a button.
  'dialog' {
    $dialog = [Screen]::Of($pids) | Where-Object { $_.Class -eq '#32770' } | Select-Object -First 1
    $parts = @(if ($dialog) { Read-Parts $dialog.Handle })
    if (!$parts) { 'null'; return }
    $buttons = @($parts | Where-Object { $_.id -match '^CommandButton_\d+$' })
    $target = $buttons | Where-Object { $_.name -eq $Button } | Select-Object -First 1
    if ($File) { [Screen]::Capture($dialog.Handle, $File) }
    if ($target) { [Screen]::Press($dialog.Handle, [int] ($target.id -replace '\D')) }
    ConvertTo-Json -Compress @{
      title = $dialog.Title
      text = ($parts | Where-Object { $_.id -eq 'ContentText' }).name
      buttons = @($buttons | ForEach-Object { $_.name })
      pressed = [bool] $target
    }
  }
  # The uninstaller's window, or the question over it: its texts and its box. With -Tick, ticks the box.
  # With -Button, presses that one once it's there and isn't greyed out.
  'uninstaller' {
    $window = [Screen]::Of($pids) | Where-Object { $_.Class -eq '#32770' -and $_.Title -like "$Title*" } |
      Select-Object -First 1
    $parts = @(if ($window) { Read-Parts $window.Handle })
    if (!$parts) { 'null'; return }
    $buttons = @($parts | Where-Object { $_.class -eq 'Button' })
    # Tauri's page makes its box without an ID.
    $box = $buttons | Where-Object { !$_.id } | Select-Object -First 1
    if ($Tick -and $box) {
      [Screen]::Tick($box.handle)
      Start-Sleep -Milliseconds 300
    }
    if ($File) { [Screen]::Capture($window.Handle, $File) }
    $target = $buttons | Where-Object { $_.name -eq $Button -and $_.enabled } | Select-Object -First 1
    if ($target) { [Screen]::Click($target.handle) }
    ConvertTo-Json -Compress @{
      box = $box.name
      texts = @($parts | Where-Object { $_.class -eq 'Static' -and $_.name } | ForEach-Object { $_.name })
      pressed = [bool] $target
    }
  }
  # Has a file open again and again, a fraction of a second at a time, until it's stopped.
  'hold' {
    while ($true) {
      try {
        $open = [IO.File]::Open($File, 'Open', 'Read', 'Read')
        Start-Sleep -Milliseconds 300
        $open.Close()
      } catch [IO.IOException] { }
      Start-Sleep -Milliseconds 40
    }
  }
  # Takes the app's toasts out of the notification center, where they'd outlive the app.
  'clear-toasts' {
    [void] [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    [Windows.UI.Notifications.ToastNotificationManager]::History.Clear($AppId)
  }
  # Presses a button in the app's page by its name, as a screen reader does. Does nothing when it isn't there.
  'begin' {
    $main = [Screen]::Of($pids) | Where-Object { $_.Class -eq 'Tauri Window' } | Select-Object -First 1
    if (!$main) { return }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    try {
      $element = [Windows.Automation.AutomationElement]::FromHandle([IntPtr] $main.Handle)
      $name = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Button)
      $kind = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
      $both = [Windows.Automation.AndCondition]::new($name, $kind)
      $target = $element.FindFirst([Windows.Automation.TreeScope]::Descendants, $both)
      if ($target) { $target.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
    } catch [Windows.Automation.ElementNotAvailableException] { }
  }
  # The app window's own pixels.
  'capture' {
    $main = [Screen]::Of($pids) | Where-Object { $_.Class -eq 'Tauri Window' } | Select-Object -First 1
    if (!$main) { throw 'the app has no window' }
    [Screen]::Capture($main.Handle, $File)
  }
  # What the app window shows: how much is drawn, how much of it moves, the names of its parts, and how
  # loud the app is.
  'look' {
    $main = [Screen]::Of($pids) | Where-Object { $_.Class -eq 'Tauri Window' } | Select-Object -First 1
    if (!$main) { 'null'; return }
    $all = Get-AllProcesses
    $players = [Collections.Generic.HashSet[uint32]]::new()
    $all.Values | Where-Object { Test-Ours $_ $all } | ForEach-Object { [void] $players.Add($_.ProcessId) }
    $seen = [Screen]::Look($main.Handle, 700, $File, $players)
    if (!$seen) { 'null'; return }
    $drawn, $moved, $sound = $seen
    ConvertTo-Json -Compress @{
      inFront = [Screen]::InFront($main.Handle)
      drawn = $drawn
      moved = $moved
      sound = $sound
      names = @(Read-Parts $main.Handle | Where-Object { $_.name } | ForEach-Object { $_.name } | Select-Object -Unique)
    }
  }
  default { throw "unknown action $Action" }
}
