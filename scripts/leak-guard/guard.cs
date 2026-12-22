// The Windows half of the test run's leak guard: a Job Object per test worker. Windows puts every
// process a member starts into the same job, so the job's list is everything the worker's files
// started and that still runs, however deep, even when the processes in between are gone.
//
// Started by global-setup.mjs through PowerShell's Add-Type (C# 5), one line in, one line out:
//   <id> join <job> <pid>   put the test worker into a new job, before it starts anything
//   <id> list <job>         the job's members, without the worker
//   <id> end <job>          end those members; answers what they were
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;

public static class LeakGuard
{
    const int BasicProcessIdList = 3;
    const uint Terminate = 0x0001, SetQuota = 0x0100, QueryLimited = 0x1000;
    const int MoreData = 234;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr info, int size, IntPtr used);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    class Job { public IntPtr Handle; public int Worker; }

    static readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();

    public static void Serve()
    {
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            string[] p = line.Split(' ');
            string reply;
            try { reply = "ok " + Answer(p); }
            catch (Exception e) { reply = "error " + e.Message.Replace('\r', ' ').Replace('\n', ' '); }
            Console.Out.WriteLine(p[0] + " " + reply);
            Console.Out.Flush();
        }
    }

    static string Answer(string[] p)
    {
        if (p[1] == "join") return Join(p[2], int.Parse(p[3]));
        Job job = jobs[p[2]];
        if (p[1] == "list") return string.Join(",", Members(job));
        if (p[1] == "end") return End(job);
        throw new ArgumentException("unknown request " + p[1]);
    }

    static string Join(string name, int pid)
    {
        // No limits at all: nothing may break away from the job, and nothing in it is restricted.
        IntPtr handle = CreateJobObjectW(IntPtr.Zero, null);
        if (handle == IntPtr.Zero) throw new Win32Exception();
        IntPtr worker = OpenProcess(Terminate | SetQuota, false, pid);
        if (worker == IntPtr.Zero) throw new Win32Exception();
        try { if (!AssignProcessToJobObject(handle, worker)) throw new Win32Exception(); }
        finally { CloseHandle(worker); }
        jobs[name] = new Job { Handle = handle, Worker = pid };
        return "";
    }

    static List<int> Members(Job job)
    {
        for (int room = 256; ; room *= 4)
        {
            int size = 8 + room * IntPtr.Size;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!QueryInformationJobObject(job.Handle, BasicProcessIdList, buffer, size, IntPtr.Zero))
                {
                    if (Marshal.GetLastWin32Error() == MoreData) continue;
                    throw new Win32Exception();
                }
                List<int> pids = new List<int>();
                int count = Marshal.ReadInt32(buffer, 4);
                for (int i = 0; i < count; i++)
                {
                    int pid = (int)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64();
                    if (pid != job.Worker) pids.Add(pid);
                }
                return pids;
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
    }

    static string End(Job job)
    {
        List<string> ended = new List<string>();
        // More than one round: a member can start another while the others end.
        for (int round = 0; round < 5; round++)
        {
            List<int> pids = Members(job);
            if (pids.Count == 0) break;
            Dictionary<int, string> described = Describe(pids);
            foreach (int pid in pids)
            {
                // The check and the kill use one handle, so the PID can't have changed hands.
                IntPtr process = OpenProcess(Terminate | QueryLimited, false, pid);
                if (process == IntPtr.Zero) continue;
                try
                {
                    bool member;
                    if (!IsProcessInJob(process, job.Handle, out member) || !member) continue;
                    if (!TerminateProcess(process, 1)) continue;
                    string what;
                    ended.Add(described.TryGetValue(pid, out what) ? what : pid + ":0:");
                }
                finally { CloseHandle(process); }
            }
        }
        return string.Join(",", ended);
    }

    /// Each as pid:parentPid:base64(command line). One query for all of them: each takes half a second.
    static Dictionary<int, string> Describe(List<int> pids)
    {
        Dictionary<int, string> described = new Dictionary<int, string>();
        string query = "SELECT ProcessId, ParentProcessId, Name, CommandLine FROM Win32_Process WHERE ProcessId = "
            + string.Join(" OR ProcessId = ", pids);
        using (ManagementObjectSearcher search = new ManagementObjectSearcher(query))
        foreach (ManagementBaseObject row in search.Get())
        {
            int pid = Convert.ToInt32(row["ProcessId"]);
            string command = Convert.ToString(row["CommandLine"]);
            if (command == "") command = Convert.ToString(row["Name"]);
            described[pid] = pid + ":" + row["ParentProcessId"] + ":" + Convert.ToBase64String(Encoding.UTF8.GetBytes(command));
        }
        return described;
    }
}
