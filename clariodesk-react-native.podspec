require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "clariodesk-react-native"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://clariodesk.com"
  s.license      = package["license"]
  s.authors      = "ClarioDesk"
  s.platforms    = { :ios => "13.0" }
  s.source       = { :git => "https://github.com/clariodesk/clariodesk.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"

  # Lets the new-architecture interop layer pick the module up automatically
  # while still building on the legacy bridge.
  if respond_to?(:install_modules_dependencies, true)
    install_modules_dependencies(s)
  else
    s.dependency "React-Core"
  end
end
