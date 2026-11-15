param(
    [Parameter(Mandatory = $true)][string]$PayloadPath,
    [Parameter(Mandatory = $true)][string]$IconPath
)

$ErrorActionPreference = 'Stop'
$payload = [IO.File]::ReadAllText($PayloadPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
$Title = [string]$payload.title
$StatusText = [string]$payload.status
$DetailText = [string]$payload.detail
$ViewText = [string]$payload.view
$LaterText = [string]$payload.later
$TimeText = [string]$payload.now
$Url = [string]$payload.url
$target = [Uri]$Url
if ($target.Scheme -ne 'http' -or !($target.Host -eq 'localhost' -or $target.Host -eq '::1' -or $target.Host -match '^127\.')) {
    throw 'Notification links must stay on this computer.'
}

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Width="468" Height="238" WindowStyle="None" ResizeMode="NoResize"
        AllowsTransparency="True" Background="Transparent" ShowInTaskbar="False"
        Topmost="True" ShowActivated="True" WindowStartupLocation="Manual">
  <Border Background="#FFFFFF" BorderBrush="#D8E0DE" BorderThickness="1" CornerRadius="9" Padding="0">
    <Border.Effect>
      <DropShadowEffect BlurRadius="28" ShadowDepth="8" Opacity="0.22" Color="#202B2B" />
    </Border.Effect>
    <Grid>
      <Grid.RowDefinitions><RowDefinition Height="62"/><RowDefinition Height="*"/></Grid.RowDefinitions>
      <Grid Grid.Row="0" Margin="17,0,10,0">
        <Grid.ColumnDefinitions><ColumnDefinition Width="42"/><ColumnDefinition Width="*"/><ColumnDefinition Width="32"/></Grid.ColumnDefinitions>
        <Border Width="34" Height="34" CornerRadius="8" VerticalAlignment="Center" Background="#E7F1EF">
          <Image x:Name="AppIcon" Width="30" Height="30" Stretch="Uniform" />
        </Border>
        <StackPanel Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
          <TextBlock Text="Pi Web" FontSize="14" FontWeight="SemiBold" Foreground="#273B39" />
          <Ellipse Width="3" Height="3" Fill="#8A9692" Margin="9,0" VerticalAlignment="Center" />
          <TextBlock x:Name="TimeText" FontSize="12" Foreground="#75817E" />
        </StackPanel>
        <Button x:Name="CloseButton" Grid.Column="2" Width="30" Height="30" Content="X" FontSize="20"
                Background="Transparent" BorderThickness="0" Foreground="#53615E" />
      </Grid>
      <Border Grid.Row="0" VerticalAlignment="Bottom" Height="1" Background="#EDF0EF" />
      <Grid Grid.Row="1" Margin="20,12,20,14">
        <Grid.RowDefinitions><RowDefinition Height="36"/><RowDefinition Height="25"/><RowDefinition Height="21"/><RowDefinition Height="*"/></Grid.RowDefinitions>
        <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
          <Border Width="28" Height="28" CornerRadius="14" Background="#E0F2EB">
            <Path Data="M 4,12 L 10,18 L 22,6" Stroke="#17734F" StrokeThickness="2.2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" Width="16" Height="14" HorizontalAlignment="Center" VerticalAlignment="Center" />
          </Border>
          <TextBlock x:Name="StatusText" Margin="10,0,0,0" Text="Task finished" FontSize="17" FontWeight="SemiBold" Foreground="#1D2927" VerticalAlignment="Center" />
        </StackPanel>
        <TextBlock x:Name="SessionText" Grid.Row="1" Margin="38,3,0,0" FontSize="13" Foreground="#33413E"
                   TextTrimming="CharacterEllipsis" VerticalAlignment="Center" />
        <TextBlock x:Name="DetailText" Grid.Row="2" Margin="38,0,0,0" FontSize="12" Foreground="#75817E" VerticalAlignment="Center" />
        <StackPanel Grid.Row="3" Orientation="Horizontal" Margin="38,8,0,0" VerticalAlignment="Top">
          <Button x:Name="ViewButton" Height="34" Padding="15,0" Background="#216B5C" BorderThickness="0" Foreground="White" FontWeight="SemiBold" />
          <Button x:Name="LaterButton" Height="34" Padding="12,0" Margin="9,0,0,0" Background="White" BorderBrush="#D8E0DE" Foreground="#465451" />
          <TextBlock Text="Pi Web Tray" FontSize="10" Foreground="#8A9491" Margin="16,0,0,0" VerticalAlignment="Center" />
        </StackPanel>
      </Grid>
    </Grid>
  </Border>
</Window>
'@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)
$window.Title = 'Pi Web'
$work = [System.Windows.SystemParameters]::WorkArea
$window.Left = [Math]::Max($work.Left + 12, $work.Right - $window.Width - 22)
$window.Top = [Math]::Max($work.Top + 12, $work.Bottom - $window.Height - 20)

$window.FindName('StatusText').Text = $StatusText
$window.FindName('DetailText').Text = $DetailText
$window.FindName('ViewButton').Content = $ViewText
$window.FindName('LaterButton').Content = $LaterText
$window.FindName('TimeText').Text = $TimeText

if (Test-Path -LiteralPath $IconPath) {
    $bitmap = New-Object Windows.Media.Imaging.BitmapImage
    $bitmap.BeginInit()
    $bitmap.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $bitmap.UriSource = [System.Uri]::new($IconPath)
    $bitmap.EndInit()
    $window.FindName('AppIcon').Source = $bitmap
}

$window.FindName('CloseButton').Add_Click({ $window.Close() })
$window.FindName('LaterButton').Add_Click({ $window.Close() })
$window.FindName('ViewButton').Add_Click({ Start-Process -FilePath $Url; $window.Close() })
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromSeconds(14)
$timer.Add_Tick({ $timer.Stop(); $window.Close() })
$window.Add_Closed({ $timer.Stop() })
$window.Add_MouseLeftButtonDown({ if ($_.ButtonState -eq 'Pressed') { $window.DragMove() } })
$window.Add_Loaded({ $timer.Start() })
[void]$window.ShowDialog()
