package main

import (
	"archive/zip"
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	repoOwner   = "trongnhan0312"
	repoName    = "BinCare-Fugalo"
	releaseAPI  = "https://api.github.com/repos/" + repoOwner + "/" + repoName + "/releases/latest"
	mainZipURL  = "https://github.com/" + repoOwner + "/" + repoName + "/archive/refs/heads/main.zip"
	appExeName  = "BinCare.exe"
)

type ghAsset struct {
	Name               string `json:"name"`
	BrowserDownloadURL string `json:"browser_download_url"`
	Size               int64  `json:"size"`
}

type ghRelease struct {
	TagName string    `json:"tag_name"`
	Name    string    `json:"name"`
	Assets  []ghAsset `json:"assets"`
}

func httpClient() *http.Client {
	return &http.Client{Timeout: 10 * time.Minute}
}

func stopRunningBinCare() {
	if runtime.GOOS != "windows" {
		return
	}
	fmt.Println("[1/4] Dang dong BinCare.exe (neu dang chay)...")
	_ = exec.Command("taskkill", "/IM", appExeName, "/F").Run()
	time.Sleep(1500 * time.Millisecond)
}

func fetchLatestRelease() (*ghRelease, error) {
	req, err := http.NewRequest("GET", releaseAPI, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "BinCare-Updater/1.0")
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var rel ghRelease
	if err := json.NewDecoder(resp.Body).Decode(&rel); err != nil {
		return nil, err
	}
	return &rel, nil
}

func downloadFile(url, dest string) error {
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "BinCare-Updater/1.0")
	resp, err := httpClient().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("tai that bai (HTTP %d)", resp.StatusCode)
	}

	tmp := dest + ".downloading"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	total := resp.ContentLength
	var written int64
	buf := make([]byte, 64*1024)
	lastPct := -1
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				f.Close()
				_ = os.Remove(tmp)
				return werr
			}
			written += int64(n)
			if total > 0 {
				pct := int(written * 100 / total)
				if pct/5 != lastPct/5 {
					lastPct = pct
					fmt.Printf("\r      Dang tai: %d%% (%.1f / %.1f MB)", pct, float64(written)/(1024*1024), float64(total)/(1024*1024))
				}
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			_ = os.Remove(tmp)
			return rerr
		}
	}
	fmt.Println()
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dest)
}

func atomicReplace(srcNew, target string) error {
	bak := target + ".bak"
	_ = os.Remove(bak)
	if _, err := os.Stat(target); err == nil {
		if err := os.Rename(target, bak); err != nil {
			return fmt.Errorf("khong the sao luu file cu (%w) - hay dong BinCare.exe truoc", err)
		}
	}
	if err := os.Rename(srcNew, target); err != nil {
		_ = os.Rename(bak, target)
		return err
	}
	_ = os.Remove(bak)
	return nil
}

func updateFromGitRepo(dir string) error {
	fmt.Println("[2/4] Phat hien thu muc ma nguon Git -> dang keo ban moi nhat tu GitHub...")
	for _, args := range [][]string{
		{"fetch", "origin", "main"},
		{"reset", "--hard", "origin/main"},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("git %s that bai: %w", strings.Join(args, " "), err)
		}
	}
	fmt.Println("[3/4] Dang cap nhat thu vien Node & build lai ung dung...")
	npmCmd := "npm"
	if runtime.GOOS == "windows" {
		npmCmd = "npm.cmd"
	}
	for _, args := range [][]string{{"install", "--no-audit", "--no-fund"}, {"run", "build"}} {
		cmd := exec.Command(npmCmd, args...)
		cmd.Dir = dir
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		if err := cmd.Run(); err != nil {
			fmt.Printf("      [Canh bao] %s %s: %v\n", npmCmd, strings.Join(args, " "), err)
		}
	}
	venvPy := filepath.Join(dir, ".venv", "Scripts", "python.exe")
	if _, err := os.Stat(venvPy); err == nil {
		fmt.Println("[4/4] Dang cap nhat thu vien Python/Camoufox...")
		cmd := exec.Command(venvPy, "-m", "pip", "install", "-q", "-r", filepath.Join(dir, "requirements.txt"))
		cmd.Dir = dir
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		_ = cmd.Run()
	}
	return nil
}

func updatePythonFromMainZip(dir string) error {
	fmt.Println("[2/4] Khong co GitHub Release .exe -> dang tai ban cap nhat moi nhat tu nhanh main...")
	zipPath := filepath.Join(os.TempDir(), "bincare-main-update.zip")
	defer os.Remove(zipPath)
	if err := downloadFile(mainZipURL, zipPath); err != nil {
		return err
	}
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer r.Close()

	updated := 0
	for _, f := range r.File {
		idx := strings.Index(f.Name, "/")
		if idx < 0 {
			continue
		}
		rel := f.Name[idx+1:]
		if rel == "" {
			continue
		}
		// Cap nhat thu muc python/, requirements.txt va cac script .bat
		if !strings.HasPrefix(rel, "python/") && rel != "requirements.txt" && !strings.HasSuffix(rel, ".bat") {
			continue
		}
		dest := filepath.Join(dir, filepath.FromSlash(rel))
		if f.FileInfo().IsDir() {
			_ = os.MkdirAll(dest, 0o755)
			continue
		}
		_ = os.MkdirAll(filepath.Dir(dest), 0o755)
		rc, err := f.Open()
		if err != nil {
			continue
		}
		out, err := os.Create(dest)
		if err != nil {
			rc.Close()
			continue
		}
		_, _ = io.Copy(out, rc)
		out.Close()
		rc.Close()
		updated++
	}
	fmt.Printf("[3/4] Da cap nhat %d tep tu nhanh main moi nhat.\n", updated)
	return nil
}

func launchAppIfExists(dir string) {
	exePath := filepath.Join(dir, appExeName)
	if _, err := os.Stat(exePath); err == nil && runtime.GOOS == "windows" {
		fmt.Println("[4/4] Dang mo lai BinCare.exe...")
		cmd := exec.Command(exePath)
		cmd.Dir = dir
		_ = cmd.Start()
	}
}

func pauseExit(code int) {
	fmt.Println()
	fmt.Print("Nhan Enter de dong cua so...")
	_, _ = bufio.NewReader(os.Stdin).ReadBytes('\n')
	os.Exit(code)
}

func main() {
	fmt.Println("============================================================")
	fmt.Println("          BinCare Auto-Updater (Windows 64-bit)")
	fmt.Println("============================================================")
	fmt.Println()

	exeSelf, err := os.Executable()
	if err != nil {
		fmt.Printf("[LOI] Khong xac dinh duoc thu muc chay: %v\n", err)
		pauseExit(1)
	}
	baseDir := filepath.Dir(exeSelf)
	stopRunningBinCare()

	// Uu tien 1: Kiem tra GitHub Releases co file BinCare.exe moi nhat
	rel, relErr := fetchLatestRelease()
	if relErr == nil && rel != nil {
		var exeAsset *ghAsset
		for i := range rel.Assets {
			nameLow := strings.ToLower(rel.Assets[i].Name)
			if nameLow == "bincare.exe" || (strings.HasPrefix(nameLow, "bincare") && strings.HasSuffix(nameLow, ".exe")) {
				exeAsset = &rel.Assets[i]
				break
			}
		}
		if exeAsset != nil {
			fmt.Printf("[2/4] Tim thay phien ban moi: %s (%s)\n", rel.TagName, exeAsset.Name)
			targetExe := filepath.Join(baseDir, appExeName)
			newExe := targetExe + ".new"
			if err := downloadFile(exeAsset.BrowserDownloadURL, newExe); err != nil {
				fmt.Printf("[LOI] Khong tai duoc %s: %v\n", exeAsset.Name, err)
				pauseExit(1)
			}
			fmt.Println("[3/4] Dang thay the BinCare.exe bang ban moi nhat...")
			if err := atomicReplace(newExe, targetExe); err != nil {
				fmt.Printf("[LOI] %v\n", err)
				pauseExit(1)
			}
			fmt.Println("      Cap nhat BinCare.exe thanh cong!")
			launchAppIfExists(baseDir)
			fmt.Println("\nHOAN TAT CAP NHAT!")
			pauseExit(0)
		}
	}

	// Uu tien 2: Thu muc ma nguon co .git
	if _, err := os.Stat(filepath.Join(baseDir, ".git")); err == nil {
		if err := updateFromGitRepo(baseDir); err != nil {
			fmt.Printf("[LOI] %v\n", err)
			pauseExit(1)
		}
		launchAppIfExists(baseDir)
		fmt.Println("\nHOAN TAT CAP NHAT TU GITHUB!")
		pauseExit(0)
	}

	// Uu tien 3: Thu muc portable chua co GitHub Release -> cap nhat python/ + script tu nhanh main
	if err := updatePythonFromMainZip(baseDir); err != nil {
		fmt.Printf("[LOI] Khong the cap nhat tu GitHub: %v\n", err)
		pauseExit(1)
	}
	launchAppIfExists(baseDir)
	fmt.Println("\nHOAN TAT CAP NHAT!")
	pauseExit(0)
}
