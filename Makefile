.PHONY: e2e e2e-sqlite e2e-postgres e2e-restart

e2e:
	@bash e2e/run-e2e.sh all

e2e-sqlite:
	@bash e2e/run-e2e.sh sqlite

e2e-postgres:
	@bash e2e/run-e2e.sh postgres

e2e-restart:
	@bash e2e/run-e2e.sh restart
