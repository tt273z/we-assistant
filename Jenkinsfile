pipeline {
    agent any
    options {
        skipDefaultCheckout(true)
        disableConcurrentBuilds()
        timeout(time: 10, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '20', artifactNumToKeepStr: '8'))
    }
    environment {
        PATH = "/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        COPYFILE_DISABLE = '1'
    }
    stages {
        stage('Checkout') {
            steps {
                deleteDir()
                script {
                    def revision = checkout scm
                    def branch = env.BRANCH_NAME ?: revision.GIT_BRANCH.replaceFirst('^origin/', '')
                    if (env.CHANGE_ID || !(branch ==~ /master|(?:feature|fix|refactor|hotfix)\/[a-zA-Z0-9._-]+/)) {
                        error('Unsupported branch or pull request build')
                    }
                    env.PACKAGE = "we-assistant-${branch.replace('/', '-')}-${revision.GIT_COMMIT.take(12)}.tar.gz"
                }
                sh 'git log -1 --oneline && node --version'
            }
        }
        stage('Check') {
            steps { sh 'npm run check' }
        }
        stage('Test') {
            steps { sh 'npm test' }
        }
        stage('Build and package') {
            steps { sh 'npm run build && tar -czf "$PACKAGE" -C dist .' }
        }
        stage('Verify plugin and isolation') {
            steps { sh 'npm run verify -- "$PACKAGE"' }
        }
        stage('Archive') {
            steps {
                sh 'shasum -a 256 "$PACKAGE" > "$PACKAGE.sha256"'
                archiveArtifacts artifacts: 'we-assistant-*.tar.gz,we-assistant-*.tar.gz.sha256', fingerprint: true
            }
        }
    }
}
