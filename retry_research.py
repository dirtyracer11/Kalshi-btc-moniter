"""Bounded retries for transient research failures."""
import subprocess, sys, time
def main():
    if len(sys.argv)<2:
        raise SystemExit("Supply a command")
    for attempt in range(3):
        result=subprocess.run(sys.argv[1:],capture_output=True,text=True)
        print(result.stdout,flush=True)
        print(result.stderr,file=sys.stderr,flush=True)
        if result.returncode==0:
            return
        if not any(s in result.stderr for s in ("HTTP Error 429","HTTP Error 502","HTTP Error 503","HTTP Error 504","TimeoutError","URLError")):
            raise SystemExit(result.returncode)
        if attempt<2:
            time.sleep(15*2**attempt)
    raise SystemExit(result.returncode)
if __name__=="__main__":
    main()
