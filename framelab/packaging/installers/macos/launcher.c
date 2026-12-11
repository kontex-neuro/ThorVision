// Main executable of "FrameLab Setup.app".
//
// It runs Contents/Resources/launch.sh with /bin/sh and passes its own arguments on. The app needs a
// compiled executable here so that the bundle carries an ordinary code signature.
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    char executable[PATH_MAX];
    char contents[PATH_MAX];
    char script[PATH_MAX];
    uint32_t size = sizeof(executable);

    // <app>/Contents/MacOS/<executable>  ->  <app>/Contents
    if (_NSGetExecutablePath(executable, &size) != 0 || realpath(executable, contents) == NULL) {
        fputs("FrameLab Setup cannot find its own files.\n", stderr);
        return 1;
    }
    for (int level = 0; level < 2; level++) {
        char *slash = strrchr(contents, '/');
        if (slash == NULL) {
            fputs("FrameLab Setup is not inside an application bundle.\n", stderr);
            return 1;
        }
        *slash = '\0';
    }
    if (snprintf(script, sizeof(script), "%s/Resources/launch.sh", contents) >= (int)sizeof(script)) {
        fputs("FrameLab Setup is installed in a folder whose path is too long.\n", stderr);
        return 1;
    }

    char **arguments = calloc((size_t)argc + 2, sizeof(char *));
    if (arguments == NULL) {
        return 1;
    }
    arguments[0] = "/bin/sh";
    arguments[1] = script;
    for (int index = 1; index < argc; index++) {
        arguments[index + 1] = argv[index];
    }
    execv("/bin/sh", arguments);
    perror("FrameLab Setup could not start");
    return 1;
}
