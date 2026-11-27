# Local SonarQube

For SonarQube Server requests on this workstation, use `http://localhost:9000` (for scanners, set `SONAR_HOST_URL` to that URL). To verify the server, run `curl --noproxy '*' -fsS --max-time 5 http://localhost:9000/api/system/status`; a `status` of `UP` means it is reachable. If it is unavailable, report that rather than guessing another host or switching to SonarQube Cloud.

SonarQube for IDE (SonarLint) on ports `64120–64130` is a separate service, not the SonarQube Server API.
