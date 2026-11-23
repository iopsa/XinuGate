package executor

import xinugateauth "xinugate/sdk/xinugate/auth"

// ForAPIKey binds configuration once after credential selection. Value receivers
// copy executor configuration while preserving shared transport/session stores.
func (e CodexExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e ClaudeExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e GeminiExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e GeminiVertexExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e OpenAICompatExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e MetaExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e XAIExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	e.cfg = e.cfg.ForAPIKey()
	return &e
}

func (e CodexWebsocketsExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	if e.CodexExecutor != nil {
		e.CodexExecutor = e.CodexExecutor.ForAPIKey().(*CodexExecutor)
	}
	return &e
}

func (e XAIWebsocketsExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	if e.XAIExecutor != nil {
		e.XAIExecutor = e.XAIExecutor.ForAPIKey().(*XAIExecutor)
	}
	return &e
}

func (e CodexAutoExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	if e.httpExec != nil {
		e.httpExec = e.httpExec.ForAPIKey().(*CodexExecutor)
	}
	if e.wsExec != nil {
		e.wsExec = e.wsExec.ForAPIKey().(*CodexWebsocketsExecutor)
	}
	return &e
}

func (e XAIAutoExecutor) ForAPIKey() xinugateauth.ProviderExecutor {
	if e.httpExec != nil {
		e.httpExec = e.httpExec.ForAPIKey().(*XAIExecutor)
	}
	if e.wsExec != nil {
		e.wsExec = e.wsExec.ForAPIKey().(*XAIWebsocketsExecutor)
	}
	return &e
}
