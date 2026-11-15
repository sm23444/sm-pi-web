# Run with Windows PowerShell: powershell -NoProfile -File scripts/windows/build-icon.ps1
# Every frame is resized directly from the original raster; no intermediate files are used.
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$sourcePath = Join-Path $PSScriptRoot '../../public/icons/icon-512.png'
$outputPath = Join-Path $PSScriptRoot 'pi-web-tray.ico'
$sizes = @(16, 20, 24, 32, 40, 48, 64, 128, 256)

# Emit only the native handle cleanup declaration in memory (no compiler/temp files).
$assemblyName = New-Object Reflection.AssemblyName('PiWeb.IconBuilder')
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($assemblyName, [Reflection.Emit.AssemblyBuilderAccess]::Run)
$module = $assembly.DefineDynamicModule('NativeMethods')
$type = $module.DefineType('PiWeb.IconNativeMethods', [Reflection.TypeAttributes]'Public, Abstract, Sealed')
$method = $type.DefinePInvokeMethod('DestroyIcon', 'user32.dll',
    [Reflection.MethodAttributes]'Public, Static, PinvokeImpl', [Reflection.CallingConventions]::Standard,
    [bool], [Type[]]@([IntPtr]), [Runtime.InteropServices.CallingConvention]::Winapi,
    [Runtime.InteropServices.CharSet]::Auto)
$method.SetImplementationFlags($method.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
$nativeMethods = $type.CreateType()

$source = [Drawing.Image]::FromFile($sourcePath)
$frames = @()
try {
    if ($source.Width -ne 512 -or $source.Height -ne 512 -or $source.RawFormat.Guid -ne [Drawing.Imaging.ImageFormat]::Png.Guid) {
        throw 'Expected the original 512x512 PNG logo.'
    }
    foreach ($size in $sizes) {
        $bitmap = New-Object Drawing.Bitmap($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $graphics = $null
        $attributes = $null
        $stream = New-Object IO.MemoryStream
        $icon = $null
        $handle = [IntPtr]::Zero
        try {
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
            $graphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
            $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $attributes = New-Object Drawing.Imaging.ImageAttributes
            $attributes.SetWrapMode([Drawing.Drawing2D.WrapMode]::TileFlipXY)
            $destination = New-Object Drawing.Rectangle(0, 0, $size, $size)
            $graphics.DrawImage($source, $destination, 0, 0, $source.Width, $source.Height, [Drawing.GraphicsUnit]::Pixel, $attributes)
            $graphics.Dispose()
            $graphics = $null

            # GetHicon/Save supplies the Windows DIB layout and doubled height.
            # .NET Framework Save can quantize HICONs to 4bpp, so restore the
            # resized bitmap's 32-bit BGRA pixels and transparency below.
            # DIB also lets older Windows drawing APIs decode the 256px frame.
            $handle = $bitmap.GetHicon()
            $icon = [Drawing.Icon]::FromHandle($handle)
            $icon.Save($stream)
            $single = $stream.ToArray()
            $dimension = if ($size -eq 256) { 0 } else { $size }
            if ([BitConverter]::ToUInt16($single, 0) -ne 0 -or
                [BitConverter]::ToUInt16($single, 2) -ne 1 -or
                [BitConverter]::ToUInt16($single, 4) -ne 1 -or
                $single[6] -ne $dimension -or $single[7] -ne $dimension) {
                throw "Unexpected single-frame ICO directory for ${size}px."
            }
            $length = [BitConverter]::ToUInt32($single, 14)
            $offset = [BitConverter]::ToUInt32($single, 18)
            if ($offset -lt 22 -or $length -lt 40 -or [long]$offset + $length -ne $single.Length) {
                throw "Invalid ICO payload bounds for ${size}px."
            }
            $payload = New-Object byte[] $length
            [Array]::Copy($single, $offset, $payload, 0, $length)
            if ([BitConverter]::ToUInt32($payload, 0) -ne 40 -or
                [BitConverter]::ToInt32($payload, 4) -ne $size -or
                [BitConverter]::ToInt32($payload, 8) -ne $size * 2 -or
                [BitConverter]::ToUInt16($payload, 12) -ne 1 -or
                [BitConverter]::ToUInt32($payload, 16) -ne 0) {
                throw "Expected an uncompressed Windows DIB for ${size}px."
            }
            $maskStride = [int][Math]::Ceiling($size / 32.0) * 4
            $pixelLength = $size * $size * 4
            $dib = New-Object byte[] (40 + $pixelLength + $maskStride * $size)
            [Array]::Copy($payload, 0, $dib, 0, 40)
            [Array]::Clear($dib, 20, 20) # No palette or resolution metadata.
            [BitConverter]::GetBytes([uint16]32).CopyTo($dib, 14)
            [BitConverter]::GetBytes([uint32]($dib.Length - 40)).CopyTo($dib, 20)
            $locked = $bitmap.LockBits($destination, [Drawing.Imaging.ImageLockMode]::ReadOnly, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
            try {
                for ($row = 0; $row -lt $size; $row++) {
                    $pixelOffset = 40 + ($size - 1 - $row) * $size * 4
                    [Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($locked.Scan0, $row * $locked.Stride), $dib, $pixelOffset, $size * 4)
                    for ($column = 0; $column -lt $size; $column++) {
                        if ($dib[$pixelOffset + $column * 4 + 3] -eq 0) {
                            $maskOffset = 40 + $pixelLength + ($size - 1 - $row) * $maskStride + [int][Math]::Floor($column / 8.0)
                            $dib[$maskOffset] = $dib[$maskOffset] -bor (0x80 -shr ($column % 8))
                        }
                    }
                }
            } finally { $bitmap.UnlockBits($locked) }
            $payload = $dib
            $frames += [pscustomobject]@{ Size = $size; Payload = $payload }
        } finally {
            if ($null -ne $icon) { $icon.Dispose() }
            if ($handle -ne [IntPtr]::Zero) { [void]$nativeMethods.GetMethod('DestroyIcon').Invoke($null, @($handle)) }
            if ($null -ne $graphics) { $graphics.Dispose() }
            if ($null -ne $attributes) { $attributes.Dispose() }
            $stream.Dispose()
            $bitmap.Dispose()
        }
    }
} finally { $source.Dispose() }

$output = New-Object IO.MemoryStream
$writer = New-Object IO.BinaryWriter($output)
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$frames.Count)
    $offset = 6 + 16 * $frames.Count
    foreach ($frame in $frames) {
        $dimension = if ($frame.Size -eq 256) { 0 } else { $frame.Size }
        $writer.Write([byte]$dimension)
        $writer.Write([byte]$dimension)
        $writer.Write([byte]0) # True color; no palette.
        $writer.Write([byte]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$frame.Payload.Length)
        $writer.Write([uint32]$offset)
        $offset += $frame.Payload.Length
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame.Payload) }
    $writer.Flush()

    # Framework's multi-frame selector treats the 256 directory byte as zero.
    # Validate each requested frame in isolation so it actually decodes that frame.
    foreach ($size in @(16, 32, 48, 256)) {
        $frame = $frames | Where-Object { $_.Size -eq $size }
        $validation = New-Object IO.MemoryStream
        $validationWriter = New-Object IO.BinaryWriter($validation)
        $loaded = $null
        try {
            $validationWriter.Write([uint16]0)
            $validationWriter.Write([uint16]1)
            $validationWriter.Write([uint16]1)
            $directoryOffset = 6 + 16 * [Array]::IndexOf($sizes, $size)
            $directory = $output.ToArray()
            $validationWriter.Write($directory, $directoryOffset, 12)
            $validationWriter.Write([uint32]22)
            $validationWriter.Write([byte[]]$frame.Payload)
            $validationWriter.Flush()
            $validation.Position = 0
            $loaded = New-Object Drawing.Icon($validation, $size, $size)
            if ($loaded.Width -ne $size -or $loaded.Height -ne $size) { throw "Windows could not load ${size}px." }
        } finally {
            if ($null -ne $loaded) { $loaded.Dispose() }
            $validationWriter.Dispose()
            $validation.Dispose()
        }
    }
    [IO.File]::WriteAllBytes($outputPath, $output.ToArray())
} finally {
    $writer.Dispose()
    $output.Dispose()
}
Write-Output "Generated $outputPath ($($sizes -join ', ') px) from the original 512x512 PNG."
