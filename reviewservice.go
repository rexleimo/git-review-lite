package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// ReviewService owns the small local Git surface used by the app. It deliberately
// calls the user's Git installation so Git LFS and the user's Git configuration
// keep working without a second Git implementation.
type ReviewService struct {
	mu       sync.RWMutex
	repoPath string
}

type Repository struct {
	Path   string `json:"path"`
	Branch string `json:"branch"`
	Commit string `json:"commit"`
}

type Change struct {
	Path    string `json:"path"`
	Status  string `json:"status"`
	Added   int    `json:"added"`
	Deleted int    `json:"deleted"`
}

type Diff struct {
	Path  string `json:"path"`
	Patch string `json:"patch"`
}

func NewReviewService() *ReviewService {
	return &ReviewService{}
}

// ChooseRepository opens the native macOS folder picker.
func (s *ReviewService) ChooseRepository() (Repository, error) {
	app := application.Get()
	path, err := app.Dialog.OpenFile().
		SetTitle("Open Git repository").
		CanChooseDirectories(true).
		CanChooseFiles(false).
		PromptForSingleSelection()
	if err != nil {
		return Repository{}, err
	}
	if path == "" {
		return Repository{}, nil
	}
	return s.SetRepository(path)
}

func (s *ReviewService) SetRepository(path string) (Repository, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return Repository{}, err
	}
	root, err := runGit(path, "rev-parse", "--show-toplevel")
	if err != nil {
		return Repository{}, fmt.Errorf("not a Git repository: %w", err)
	}
	s.mu.Lock()
	s.repoPath = strings.TrimSpace(root)
	s.mu.Unlock()
	return s.Repository()
}

func (s *ReviewService) Repository() (Repository, error) {
	repo, err := s.currentRepo()
	if err != nil {
		return Repository{}, err
	}
	branch, _ := runGit(repo, "branch", "--show-current")
	commit, _ := runGit(repo, "rev-parse", "--short", "HEAD")
	return Repository{
		Path:   repo,
		Branch: strings.TrimSpace(branch),
		Commit: strings.TrimSpace(commit),
	}, nil
}

func (s *ReviewService) Changes() ([]Change, error) {
	repo, err := s.currentRepo()
	if err != nil {
		return nil, err
	}
	status, err := runGit(repo, "status", "--short", "--untracked-files=all")
	if err != nil {
		return nil, err
	}
	changes := parseStatus(status)
	if len(changes) == 0 {
		// A clean repository still has something useful to review. Fall back to
		// the latest commit, which mirrors how a reviewer usually starts.
		status, err = runGit(repo, "diff", "HEAD^", "HEAD", "--name-status")
		if err == nil {
			changes = parseNameStatus(status)
		}
	}
	for i := range changes {
		if changes[i].Status == "??" {
			if data, readErr := os.ReadFile(filepath.Join(repo, changes[i].Path)); readErr == nil {
				changes[i].Added = countLines(string(data))
			}
			continue
		}
		numstat, statErr := runGit(repo, "diff", "HEAD", "--numstat", "--", changes[i].Path)
		if statErr == nil {
			changes[i].Added, changes[i].Deleted = parseNumstat(numstat)
		}
	}
	return changes, nil
}

func (s *ReviewService) Diff(path string) (Diff, error) {
	repo, err := s.currentRepo()
	if err != nil {
		return Diff{}, err
	}
	path = filepath.ToSlash(filepath.Clean(path))
	if path == "." || filepath.IsAbs(path) || strings.HasPrefix(path, "../") {
		return Diff{}, fmt.Errorf("invalid file path")
	}
	patch, err := runGit(repo, "diff", "--no-ext-diff", "--unified=3", "HEAD", "--", path)
	if err != nil {
		return Diff{}, err
	}
	if patch == "" {
		patch, _ = runGit(repo, "diff", "--no-ext-diff", "--unified=3", "HEAD^", "HEAD", "--", path)
	}
	if patch == "" {
		fullPath := filepath.Join(repo, filepath.FromSlash(path))
		data, readErr := os.ReadFile(fullPath)
		if readErr != nil {
			return Diff{}, readErr
		}
		patch = untrackedPatch(path, string(data))
	}
	return Diff{Path: path, Patch: patch}, nil
}

func (s *ReviewService) currentRepo() (string, error) {
	s.mu.RLock()
	repo := s.repoPath
	s.mu.RUnlock()
	if repo == "" {
		return "", fmt.Errorf("choose a Git repository first")
	}
	return repo, nil
}

func runGit(repo string, args ...string) (string, error) {
	cmdArgs := append([]string{"-C", repo}, args...)
	cmd := exec.Command("git", cmdArgs...)
	output, err := cmd.CombinedOutput()
	if err != nil {
		message := strings.TrimSpace(string(output))
		if message == "" {
			message = err.Error()
		}
		return "", fmt.Errorf("git %s: %s", strings.Join(args, " "), message)
	}
	return string(output), nil
}

func parseStatus(output string) []Change {
	var changes []Change
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		if len(line) < 4 {
			continue
		}
		changes = append(changes, Change{Status: line[:2], Path: strings.TrimSpace(line[3:])})
	}
	return changes
}

func parseNameStatus(output string) []Change {
	var changes []Change
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		parts := strings.SplitN(line, "\t", 2)
		if len(parts) == 2 {
			changes = append(changes, Change{Status: parts[0], Path: parts[1]})
		}
	}
	return changes
}

func parseNumstat(output string) (int, int) {
	fields := strings.Fields(output)
	if len(fields) < 2 {
		return 0, 0
	}
	added, _ := strconv.Atoi(fields[0])
	deleted, _ := strconv.Atoi(fields[1])
	return added, deleted
}

func countLines(value string) int {
	if value == "" {
		return 0
	}
	return strings.Count(value, "\n") + 1
}

func untrackedPatch(path, content string) string {
	lines := strings.Split(content, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	var builder strings.Builder
	fmt.Fprintf(&builder, "diff --git a/%s b/%s\n--- /dev/null\n+++ b/%s\n@@ -0,0 +1,%d @@\n", path, path, path, len(lines))
	for _, line := range lines {
		builder.WriteByte('+')
		builder.WriteString(line)
		builder.WriteByte('\n')
	}
	return builder.String()
}
