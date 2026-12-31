# Arch Troubleshooting (aurora)

## Desktop freezes after an update: check the NVIDIA driver first

If KDE becomes slow or unresponsive after `pacman -Syu`, roll back the NVIDIA driver before you investigate anything else. On 2026-12-07 we spent hours rolling back the kernel, Plasma, Qt and firmware, testing a new user, and removing monitor scripts. None of that helped. The cause was the NVIDIA 620.x driver series.

### Symptoms

- SDDM works. After login, KDE loads, then gets slower over about 5 to 35 seconds until the keyboard and mouse stop responding.
- It happens only with 2 or more monitors connected at login. With 1 monitor, everything works. Plugging in the other monitors after login also works.
- A TTY (Ctrl+Alt+F3) still works.

### Confirm it in the logs

```bash
# KWin and kernel signatures
journalctl -b -1 | grep -c 'Pageflip timed out'          # "This is a bug in the nvidia-drm kernel driver"
journalctl -b -1 -k | grep 'Flip event timeout'          # nvidia-drm, on every head

# Pageflip errors per boot, next to the driver version. A new driver version that matches the errors is the cause.
journalctl --list-boots --no-pager | awk 'NR>1{print $2,$4,$5}' | while read id d t; do
  v=$(journalctl -b $id -k --no-pager | grep -m1 -oP 'Kernel Module for x86_64\s+\K[0-9.]+')
  echo "$d $t driver=$v pageflips=$(journalctl -b $id --no-pager | grep -c 'Pageflip timed out')"
done | tail -30
```

### Roll back to the previous driver *series*

Go back a full series, not one point release. On 2026-12-07, 620.85.02 → 620.73.04 still froze. 615.78.08 fixed it.

```bash
ls /var/cache/pacman/pkg/ | grep -E '^nvidia-open-dkms-[0-9]'   # see which versions are cached
grep 'upgraded nvidia-open-dkms' /var/log/pacman.log | tail      # see which version you ran before

V=615.78.08-1
sudo pacman -U /var/cache/pacman/pkg/{nvidia-utils,nvidia-open-dkms,lib32-nvidia-utils,opencl-nvidia}-$V-x86_64.pkg.tar.zst
dkms status | grep nvidia      # the module must show "installed" for the running kernel
```

If a version is not in the cache, use `https://archive.archlinux.org/packages/n/<pkg>/`. If an older driver does not build for a new kernel, boot `linux-lts` from GRUB (Advanced options).

Hold the driver so `-Syu` does not upgrade it again:

```
# /etc/pacman.conf, under [options]
IgnorePkg = nvidia-utils nvidia-open-dkms lib32-nvidia-utils opencl-nvidia
```

### One clean boot does not prove a fix

This bug is a race at session start. The first boot on 620.73.04 (2026-11-24) was clean, and that hid the bug for 2 weeks. After you change the driver, reboot 2 or 3 times with all monitors connected before you trust the result. Do the same before you remove the hold for a new driver.

### Current status

- **Held at:** 615.78.08 (since 2026-12-07). Bad: 620.73.04 and 620.85.02.
- **Xorg is held too**, because it depends on this driver version. See the next section. Remove both holds together.
- **Remove the hold:** when a newer series (630+) or a 620 point release fixes multi-monitor pageflip timeouts. Check the [NVIDIA forum thread](https://forums.developer.nvidia.com/t/nvidia-driver-version-620-70-06-causing-pageflip-errors-on-multimonitor-boot-nvidia-geforce-rtx-3060-linux-7-3-3-1-cachyos/388987) and [open-gpu-kernel-modules issues](https://github.com/NVIDIA/open-gpu-kernel-modules/issues).

### Things that did *not* help (do not repeat them)

- Rolling back the kernel (`linux` and `linux-lts`), linux-firmware, amd-ucode or libinput
- Rolling back Plasma 6.8.4 → 6.8.3 or Qt 6.12.1 → 6.12.0
- Deleting `~/.config/kwinoutputconfig.json`. Note: KWin rewrites this file from memory if you delete it while KDE runs. Delete it only from a TTY session with KDE stopped.
- A new test user. It froze too, so the cause is system-wide and not in `~/.config`.
- The old `fix-monitor-*` / `kick-monitors` scripts. They were removed. Monitor names changed from DP-3/4/5 to DP-1/2/3 at this time, so the scripts had stopped working anyway.

## Stuck on the cryptroot unlock screen after an update: check Xorg

On 2026-12-31, `pacman -Syu` upgraded `xorg-server` 21.1.26 → 26.1.0 while the NVIDIA driver was held at 615.78.08. The disk unlocked and the system booted, but the login screen did not start. The old unlock text stayed on the screen.

The cause: SDDM runs on Xorg. Xorg 26.1 has a new video driver ABI (28.0), and the NVIDIA 615.78.08 Xorg module refuses to load with it. The Plasma session uses Wayland, so only the login screen is affected.

### Confirm it in the logs

Log in on a TTY (Ctrl+Alt+F3):

```bash
journalctl -b -u sddm | grep 'Could not start Display server'
grep -E 'ABI|\(EE\)' /var/log/Xorg.0.log      # "video driver ABI version of 28.0 that is not ... supported"
```

### Roll back Xorg

`xf86-input-libinput` must go back too, because 1.5.0-3 needs the new Xorg.

```bash
cd /var/cache/pacman/pkg
sudo pacman -U xorg-server{,-common}-21.1.26-1-x86_64.pkg.tar.zst xf86-input-libinput-1.5.0-1-x86_64.pkg.tar.zst
```

Hold them on the same line as the NVIDIA packages:

```
# /etc/pacman.conf, under [options]
IgnorePkg = nvidia-utils nvidia-open-dkms lib32-nvidia-utils opencl-nvidia xorg-server xorg-server-common xf86-input-libinput
```

### Upgrade NVIDIA and Xorg together

Do not remove only one of the holds.

1. Find an NVIDIA driver that fixes the multi-monitor freeze **and** supports Xorg 26.1 (video driver ABI 28). We did not check if 620.x supports it.
2. Remove all seven packages from `IgnorePkg`, then run `sudo pacman -Syu`.
3. Reboot 2 or 3 times with all monitors connected. Make sure that the SDDM login screen appears and that KDE does not freeze.
4. If it fails, roll back both NVIDIA and Xorg from a TTY and put the holds back.

## Other holds

`arch/hold-bluez.sh` holds bluez. Its `sed` *replaces* every `IgnorePkg` line, including commented ones. If you run it again, add the NVIDIA and Xorg packages to the same line, or those holds are lost.
