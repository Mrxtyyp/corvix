// 终端宿主只做 PTY 和字节管道之间的转发，不解释命令或记录终端内容。
#include <errno.h>
#include <poll.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

static volatile sig_atomic_t stop, exited;
static void notice(int sig) {
    if (sig == SIGCHLD) exited = 1;
    else stop = 1;
}
static int move_bytes(int fd, void *buffer, size_t left, int writing) {
    char *p = buffer;
    while (left && !stop) {
        ssize_t n = writing ? write(fd, p, left) : read(fd, p, left);
        if (n < 0 && errno == EINTR && !stop) continue;
        if (n <= 0) return 0;
        p += n;
        left -= n;
    }
    return !left;
}

int main(int argc, char **argv) {
    if (argc < 4 || argv[3][0] != '/') return 125;
    struct winsize size = {.ws_col = atoi(argv[1]), .ws_row = atoi(argv[2])};
    if (!size.ws_col || !size.ws_row) return 125;
    struct sigaction action = {.sa_handler = notice, .sa_flags = SA_NOCLDSTOP};
    sigaction(SIGCHLD, &action, NULL);
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGHUP, &action, NULL);
    int master;
    pid_t child = forkpty(&master, NULL, NULL, &size);
    if (child < 0) return 125;
    if (!child) {
        execv(argv[3], argv + 3);
        _exit(126);
    }
    signal(SIGPIPE, SIG_IGN);
    // 输入和回显会同时填满 PTY 两端的内核缓冲。最多暂存一帧，每次可写时只推进一部分。
    char input[65536], data[65536];
    uint32_t offset = 0, pending = 0;
    if (fcntl(master, F_SETFL, O_NONBLOCK) == -1) stop = 1;
    struct pollfd fds[] = {{0, POLLIN, 0}, {master, POLLIN, 0}};
    // 以小端 32 位长度区分普通输入与缩放。长度为零时后跟两个 16 位尺寸。
    unsigned draining = 0;
    while (!stop) {
        // 包装器退出后只排空有限尾帧，持续写入的后代不能无限延长终端寿命。
        if (exited && ++draining > 32) break;
        fds[0].events = pending ? 0 : POLLIN;
        fds[1].events = POLLIN | (pending ? POLLOUT : 0);
        int n = poll(fds, 2, exited ? 0 : 250);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 || (!n && exited)) break;
        if (fds[1].revents & (POLLIN | POLLHUP | POLLERR)) {
            ssize_t len = read(master, data, sizeof(data));
            if (len < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (len <= 0 || !move_bytes(1, data, len, 1)) break;
        }
        if (exited) continue;
        if (fds[0].revents & (POLLHUP | POLLERR | POLLNVAL)) break;
        if (pending && (fds[1].revents & POLLOUT)) {
            ssize_t written = write(master, input + offset, pending);
            if (written < 0 && (errno == EINTR || errno == EAGAIN)) continue;
            if (written <= 0) break;
            offset += written;
            pending -= written;
        }
        if (fds[0].revents & POLLIN) {
            if (!move_bytes(0, &pending, 4, 0) || pending > sizeof(input)) break;
            if (pending) {
                offset = 0;
                if (!move_bytes(0, input, pending, 0)) break;
            } else {
                if (!move_bytes(0, &size.ws_col, 2, 0) || !move_bytes(0, &size.ws_row, 2, 0)
                    || !size.ws_col || !size.ws_row || ioctl(master, TIOCSWINSZ, &size)) break;
            }
        }
    }
    // 在回收组长之前终止它创建的进程组。包装器提前返回时也不能留下占用 PTY 的后代。
    pid_t fg = tcgetpgrp(master);
    if (fg > 1 && fg != child && getsid(fg) == child) kill(-fg, SIGKILL);
    kill(-child, SIGKILL);
    kill(child, SIGKILL);
    close(master);
    int status;
    while (waitpid(child, &status, 0) < 0) if (errno != EINTR) return 125;
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
