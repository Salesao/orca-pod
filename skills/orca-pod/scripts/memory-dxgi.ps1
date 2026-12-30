# Use DXGI's adapter indices, not Win32_VideoController order or Task Manager numbers.
# This script only enumerates adapters. No driver installation or persistent settings.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class OrcaAdapters {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Desc {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Name;
        public uint Vendor, Device, Subsystem, Revision;
        public UIntPtr DedicatedVideo, DedicatedSystem, Shared;
        public uint LuidLow, LuidHigh, Flags;
    }
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr factory);
    [DllImport("d3d12.dll")] static extern int D3D12CreateDevice(IntPtr adapter, int level, ref Guid iid, IntPtr output);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int EnumAdapters1(IntPtr factory, uint index, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetDesc1(IntPtr adapter, out Desc desc);
    static Delegate Method(IntPtr obj, int slot, Type type) {
        return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), slot * IntPtr.Size), type);
    }
    public static object[] List() {
        var result = new List<object>();
        var factoryId = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
        var deviceId = new Guid("189819f1-1db6-4b57-be54-1821339b85f7");
        IntPtr factory;
        Marshal.ThrowExceptionForHR(CreateDXGIFactory1(ref factoryId, out factory));
        try {
            var next = (EnumAdapters1)Method(factory, 12, typeof(EnumAdapters1));
            for (uint i = 0; i < 32; ++i) {
                IntPtr adapter;
                if (next(factory, i, out adapter) != 0) break;
                try {
                    Desc desc;
                    var describe = (GetDesc1)Method(adapter, 10, typeof(GetDesc1));
                    if (describe(adapter, out desc) != 0 || (desc.Flags & 3) != 0) continue;
                    if (D3D12CreateDevice(adapter, 0xb000, ref deviceId, IntPtr.Zero) < 0) continue;
                    result.Add(new { index = i, name = desc.Name, vendor = desc.Vendor, device = desc.Device,
                        subsystem = desc.Subsystem, revision = desc.Revision });
                } finally { Marshal.Release(adapter); }
            }
        } finally { Marshal.Release(factory); }
        return result.ToArray();
    }
}
'@
ConvertTo-Json -Compress -InputObject @([OrcaAdapters]::List())
