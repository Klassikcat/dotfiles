-- minuet-ai.nvim - LLM inline completion (virtual text) via OpenRouter
-- https://github.com/milanglacier/minuet-ai.nvim
-- Key: OPENROUTER_API_KEY=... in ~/.config/nvim/.env (falls back to the shell env).

local function env_key(name)
  local f = io.open(vim.fn.stdpath("config") .. "/.env")
  if f then
    for line in f:lines() do
      local v = line:match("^%s*" .. name .. "%s*=%s*(.-)%s*$")
      if v then
        f:close()
        return (v:gsub("^[\"'](.*)[\"']$", "%1"))
      end
    end
    f:close()
  end
  return vim.env[name]
end

---@type LazySpec
return {
  "milanglacier/minuet-ai.nvim",
  event = "InsertEnter",
  dependencies = { "nvim-lua/plenary.nvim" },
  opts = {
    provider = "openai_compatible",
    request_timeout = 2.5,
    throttle = 1500, -- raise to cut cost / rate limits
    debounce = 600,
    virtualtext = {
      auto_trigger_ft = { "*" },
      keymap = {
        accept = "<A-A>",
        accept_line = "<A-a>",
        accept_word = "<A-w>",
        prev = "<A-[>",
        next = "<A-]>",
        dismiss = "<A-e>",
      },
    },
    provider_options = {
      openai_compatible = {
        name = "Openrouter",
        api_key = function() return env_key("OPENROUTER_API_KEY") end,
        end_point = "https://openrouter.ai/api/v1/chat/completions",
        model = "deepseek/deepseek-v4.1-flash",
        optional = {
          max_tokens = 56,
          top_p = 0.9,
          provider = { sort = "throughput" },
          reasoning_effort = "none", -- thinking adds first-token latency
        },
      },
    },
  },
}
